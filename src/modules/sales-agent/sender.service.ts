import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, LessThanOrEqual, MoreThan, MoreThanOrEqual, Repository } from 'typeorm';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from './entities/sales-agent.entity';
import { NotSentError, OptedOutError, type SalesChannel } from './channels/sales-channel';
import { CampaignService } from '../campaign/campaign.service';
import { loadDoNotContact, optOutPerson } from './do-not-contact';
import { addToThread } from './thread';
import { unsubscribeUrl } from './unsubscribe-url';
import { autopilotHoldReason, phoneToChatId, preSendProblems, STOP_STATUSES } from './sales-rules';
import { EngineNotReadyError } from '../../common/errors/engine-not-ready.error';
import { retryLater } from '../../engine/adapters/cloud-api.adapter';

const MAX_SENDS_PER_CYCLE = 8;
const STUCK_SENDING_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A send Meta refused only for now is tried again after 15, 30, then 45 minutes. */
const MAX_RETRIES = 3;
const RETRY_AFTER_MS = 15 * 60 * 1000;
/** How the error of a send starts when nobody knows whether it arrived. */
const UNSURE = 'may have gone out';

export const HELD_PREFIX = 'held for your review: ';

@Injectable()
export class SalesSenderService {
  private readonly logger = new Logger(SalesSenderService.name);
  /** Gap between sends so a burst doesn't look automated; overridable in tests. */
  pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

  constructor(
    @InjectRepository(SalesOutboxItem, 'data') private readonly outbox: Repository<SalesOutboxItem>,
    @InjectRepository(SalesProspect, 'data') private readonly prospects: Repository<SalesProspect>,
    @InjectRepository(SalesConversation, 'data') private readonly conversations: Repository<SalesConversation>,
    @InjectRepository(SalesActivity, 'data') private readonly activity: Repository<SalesActivity>,
    private readonly campaigns: CampaignService,
  ) {}

  /** Sends due, approved outbox rows within each channel's daily cap. Returns how many went out. */
  async drain(
    config: SalesAgentConfig,
    channels: SalesChannel[],
    now = new Date(),
    // `config` is a snapshot from the start of the cycle; this reads the pause switch as it is now.
    paused: () => Promise<boolean> = () => Promise.resolve(config.sendingPaused),
  ): Promise<number> {
    // A row left in `sending` may or may not have gone out; never retry it blind.
    const stuck = await this.outbox.find({
      where: {
        businessId: config.businessId,
        status: 'sending',
        updatedAt: LessThan(new Date(now.getTime() - STUCK_SENDING_MS)),
      },
    });
    for (const row of stuck) await this.close(row, 'failed', `${UNSURE}: the send never finished`);
    if (await paused()) return 0;

    let sent = 0;
    for (const channel of channels) {
      if (!channel.isReady(config)) continue;
      const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const sentToday = await this.outbox.count({
        where: {
          businessId: config.businessId,
          channel: channel.name,
          status: 'sent',
          sentAt: MoreThanOrEqual(dayStart),
        },
      });
      let budget = Math.min(MAX_SENDS_PER_CYCLE - sent, channel.dailyCap(config) - sentToday);
      const hourly = channel.hourlyCap?.(config) ?? 0;
      if (hourly > 0 && budget > 0) {
        // Over the limit the rest simply waits for a later cycle; nothing is dropped.
        const sentThisHour = await this.outbox.count({
          where: {
            businessId: config.businessId,
            channel: channel.name,
            status: 'sent',
            sentAt: MoreThanOrEqual(new Date(now.getTime() - 3600_000)),
          },
        });
        budget = Math.min(budget, hourly - sentThisHour);
      }
      if (budget <= 0) continue;

      const due = await this.outbox.find({
        where: {
          businessId: config.businessId,
          channel: channel.name,
          status: 'approved',
          sendAt: LessThanOrEqual(now),
        },
        // Replies before cold follow-ups ('reply' < 'sequence').
        order: { kind: 'ASC', sendAt: 'ASC' },
        take: budget * 3,
      });
      for (const row of due) {
        if (budget <= 0) break;
        // Pause pressed mid-cycle: the rest stay approved and go out after Resume.
        if (await paused()) return sent;
        // Number disconnected or still starting: approved messages wait for it instead of failing one by one.
        if (channel.isConnected?.(config) === false) break;
        if (!(await this.sendOne(config, channel, row, now))) continue;
        sent++;
        budget--;
        if (budget > 0) await this.pause(4000 + Math.random() * 11000);
      }
    }
    return sent;
  }

  /** Re-checks everything that could have changed since approval, then sends. True when it went out. */
  private async sendOne(config: SalesAgentConfig, channel: SalesChannel, row: SalesOutboxItem, now: Date) {
    const prospect = await this.prospects.findOne({ where: { id: row.prospectId } });
    if (!prospect) return this.close(row, 'cancelled', 'prospect deleted');

    if (row.kind === 'sequence') {
      if (STOP_STATUSES.has(prospect.status)) return this.close(row, 'cancelled', `prospect is ${prospect.status}`);
      if (row.step === 1 && prospect.status === 'contacted') return this.close(row, 'cancelled', 'already contacted');
      if (row.step > 1) {
        const prev = await this.outbox.findOne({
          // Same channel: a lead that moved from WhatsApp to email has a step 1 on each.
          where: { prospectId: row.prospectId, kind: 'sequence', step: row.step - 1, channel: row.channel },
          // The newest: a lead that was started again has the steps of the first try too.
          order: { createdAt: 'DESC' },
        });
        if (!prev || ['rejected', 'cancelled', 'failed'].includes(prev.status)) {
          return this.close(row, 'cancelled', 'the earlier message was never sent');
        }
        if (prev.status !== 'sent') return false; // waits for the earlier step
        const earliest = (prev.sentAt?.getTime() ?? now.getTime()) + DAY_MS;
        if (now.getTime() < earliest) {
          await this.outbox.update(row.id, { sendAt: new Date(earliest) });
          return false;
        }
      }
    } else if (prospect.status === 'opted_out') {
      return this.close(row, 'cancelled', 'prospect opted out');
    }

    if ((await loadDoNotContact(this.prospects, this.activity, config.businessId))(prospect)) {
      return this.optOut(row, prospect);
    }
    // A STOP by phone ends the emails too; the WhatsApp channel checks its own sends.
    const chatId = channel.name === 'whatsapp' ? null : phoneToChatId(prospect.phone);
    if (chatId && (await this.campaigns.isOptedOut(config.businessId, config.whatsapp.sessionId, chatId))) {
      return this.optOut(row, prospect);
    }

    const to = channel.recipientFor(prospect);
    if (!to) return this.close(row, 'failed', `no ${channel.name} address for this prospect`);

    const problems = preSendProblems(channel.name, row.kind, row);
    if (problems.length) return this.close(row, 'failed', `gate: ${problems.join(', ')}`);

    if (row.approvedBy !== 'you') {
      if (config.requireApproval) {
        await this.outbox.update(
          { id: row.id, status: 'approved' },
          { status: 'pending_review', error: 'approval mode is on' },
        );
        return false;
      }
      const allowed = [
        config.persona.website,
        config.product.bookingUrl,
        channel.name === 'email' ? to.split('@')[1] : '',
      ];
      const hold = autopilotHoldReason(row.body, allowed.filter(Boolean));
      if (hold) {
        await this.outbox.update(
          { id: row.id, status: 'approved' },
          { status: 'pending_review', error: HELD_PREFIX + hold },
        );
        return false;
      }
    }

    const optOutUrl = channel.name === 'email' && row.kind === 'sequence' ? unsubscribeUrl(prospect.id) : '';
    if (row.kind === 'sequence' && row.step > 1 && !optOutUrl && (await channel.readsReplies?.(config)) === false) {
      if (await channel.mayReadReplies?.(config)) {
        // The mailbox could not be read since the last restart; that usually passes.
        await this.outbox.update(
          { id: row.id, status: 'approved' },
          { sendAt: new Date(now.getTime() + RETRY_AFTER_MS) },
        );
        return false;
      }
      return this.close(row, 'cancelled', 'no follow-up: this mailbox cannot receive a "no", and BASE_URL is not set');
    }

    // Atomic claim: only one worker may move a row to `sending`.
    const claim = await this.outbox.update({ id: row.id, status: 'approved' }, { status: 'sending' });
    if (!claim.affected) return false;

    const footer = await channel.footer(config, optOutUrl);
    const withFooter = row.kind === 'sequence' && footer && (channel.name === 'email' || row.step === 1);
    let body = withFooter ? `${row.body}\n\n${footer}` : row.body;
    try {
      const res = await channel.send(config, {
        to,
        subject: row.subject,
        body,
        inReplyTo: row.inReplyTo,
        unsubscribeUrl: optOutUrl,
        name: prospect.name,
        first: row.kind === 'sequence' && row.step === 1,
      });
      // Kept as what the person really got.
      if (res.template) body = `Template: ${res.template}`;
      await this.outbox.update(row.id, {
        ...(res.template ? { body } : {}),
        status: 'sent',
        sentAt: now,
        providerMessageId: res.messageId.slice(0, 300),
        error: '',
      });
    } catch (err) {
      if (err instanceof OptedOutError) return this.optOut(row, prospect);
      if (err instanceof EngineNotReadyError) {
        // Refused before anything was sent: it waits like the rest until the number is back.
        await this.outbox.update(row.id, { status: 'approved' });
        return false;
      }
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Send failed for outbox ${row.id}: ${reason}`);
      // Meta was busy or throttling: nothing went out, so the message waits and goes later.
      const tries = Number(/^retry (\d+)/.exec(row.error)?.[1] ?? 0);
      if (retryLater(err) && tries < MAX_RETRIES) {
        await this.outbox.update(row.id, {
          status: 'approved',
          sendAt: new Date(now.getTime() + RETRY_AFTER_MS * (tries + 1)),
          error: `retry ${tries + 1}: ${reason}`.slice(0, 1000),
        });
        return false;
      }
      if (err instanceof NotSentError) {
        // A follow-up WhatsApp does not allow until they write is not a failure the owner can fix.
        return this.close(row, row.step > 1 ? 'cancelled' : 'failed', `not sent: ${reason}`.slice(0, 1000));
      }
      return this.close(row, 'failed', `${UNSURE}: ${reason}`.slice(0, 1000));
    }

    if (prospect.status === 'new' || prospect.status === 'queued') {
      // Only from these two: they may have unsubscribed while the message went out.
      await this.prospects.update({ id: prospect.id, status: In(['new', 'queued']) }, { status: 'contacted' });
    }
    // Deleted while the message went out: their chat stays deleted.
    if (await this.prospects.count({ where: { id: prospect.id } })) {
      await this.appendToThread(config, prospect, channel, body);
    }
    return true;
  }

  async appendToThread(config: SalesAgentConfig, prospect: SalesProspect, channel: SalesChannel, text: string) {
    await addToThread(
      this.conversations,
      { businessId: config.businessId, prospectId: prospect.id, channel: channel.name },
      { from: 'agent', text },
    );
  }

  private async optOut(row: SalesOutboxItem, prospect: SalesProspect): Promise<false> {
    await optOutPerson(this.prospects, this.outbox, prospect);
    return this.close(row, 'cancelled', 'this person asked not to be messaged');
  }

  private async close(row: SalesOutboxItem, status: 'cancelled' | 'failed', error: string): Promise<false> {
    await this.outbox.update(row.id, { status, error });
    if (status === 'failed') {
      // It may have arrived: as 'contacted' nobody can start this lead again and send a second first message.
      const unsure = error.startsWith(UNSURE);
      await this.endSequence(row, unsure ? 'contacted' : 'write_failed', 'the earlier message was never sent');
    }
    return false;
  }

  /**
   * This step does not go out, so the later ones do not either. When it was the first one, the lead leaves
   * 'queued' for a status the owner can start again from, unless they were reached before on another channel.
   */
  async endSequence(row: SalesOutboxItem, leadStatus: 'found' | 'write_failed' | 'contacted', error: string) {
    if (row.kind !== 'sequence') return;
    const { prospectId, channel } = row;
    await this.outbox.update(
      {
        prospectId,
        kind: 'sequence',
        channel,
        step: MoreThan(row.step),
        status: In(['pending_review', 'approved']),
      },
      { status: 'cancelled', error },
    );
    if (row.step !== 1) return;
    const reached = await this.outbox.count({ where: { prospectId, status: 'sent' } });
    await this.prospects.update({ id: prospectId, status: 'queued' }, { status: reached ? 'contacted' : leadStatus });
  }
}
