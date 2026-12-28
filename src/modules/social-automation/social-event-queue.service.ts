import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, LessThanOrEqual, Not, Repository } from 'typeorm';
import { SocialCommentLog, SocialEvent, SocialMessage } from './entities/social-automation.entity';
import { IncomingComment, SocialAutomationService } from './social-automation.service';
import { IncomingMessage, SocialInboxService } from './social-inbox.service';

const TICK_MS = 60_000;
/** Longer than handling ever takes, so an event still being worked on is not picked up a second time. */
const RETRY_AFTER_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** The longest YouTube allows an app to keep comments: Developer Policies III.E.4. */
const YOUTUBE_KEEP_DAYS = 30;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Comments and DMs are saved before the platform gets its "received", then handled. Whatever a restart or an
 * error left behind is handled by the next tick.
 *
 * shortcut: one server; with several, two could pick up the same leftover event. Add a claim then.
 */
@Injectable()
export class SocialEventQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocialEventQueueService.name);
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private lastCleanup = 0;

  constructor(
    @InjectRepository(SocialEvent, 'data') private readonly events: Repository<SocialEvent>,
    @InjectRepository(SocialCommentLog, 'data') private readonly logs: Repository<SocialCommentLog>,
    private readonly social: SocialAutomationService,
    private readonly inbox: SocialInboxService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
    await this.recoverReplies().catch(err => this.logger.warn(`Checking cut-off replies failed: ${errMsg(err)}`));
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Replies cut off while being sent (a restart, an error): a person looks whether they arrived. */
  async recoverReplies(before = new Date()): Promise<void> {
    const error = 'Interrupted while answering. Look at the post: the reply may already be there.';
    const cutOff = { status: 'sending' as const, createdAt: LessThanOrEqual(before) };
    await this.logs.update({ ...cutOff, platform: Not('youtube') }, { status: 'escalated', error });
    await this.logs.update({ ...cutOff, platform: 'youtube' }, { status: 'failed', error }); // its own list
  }

  /** Saves the events (a failure here makes the platform deliver them again), then handles them. */
  async accept(comments: IncomingComment[], messages: IncomingMessage[], now = Date.now()): Promise<void> {
    const nextTryAt = new Date(now + RETRY_AFTER_MS);
    const rows = await this.events.save([
      ...comments.map(c => this.events.create({ kind: 'comment', payload: JSON.stringify(c), nextTryAt })),
      ...messages.map(m => this.events.create({ kind: 'message', payload: JSON.stringify(m), nextTryAt })),
    ]);
    for (const row of rows) void this.handle(row);
  }

  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = await this.events.find({
        where: { nextTryAt: LessThanOrEqual(now) },
        order: { createdAt: 'ASC' },
        take: 100,
      });
      for (const row of due) {
        row.attempts++;
        await this.events.update(row.id, {
          attempts: row.attempts,
          nextTryAt: new Date(now.getTime() + RETRY_AFTER_MS),
        });
        await this.handle(row);
      }
      await this.recoverReplies(new Date(now.getTime() - 15 * 60_000));
      await this.removeOld(now.getTime());
    } catch (err) {
      this.logger.error(`Social event retry failed: ${errMsg(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  /** Once an hour: YouTube comments go after 30 days, all other chats and comments when the owner set how long to keep them. */
  private async removeOld(now: number): Promise<void> {
    if (now - this.lastCleanup < HOUR_MS) return;
    this.lastCleanup = now;
    const olderThan = (days: number) => ({ createdAt: LessThan(new Date(now - days * DAY_MS)) });
    const { affected } = await this.logs.delete({ platform: 'youtube', ...olderThan(YOUTUBE_KEEP_DAYS) });
    if (affected) this.logger.log(`Deleted ${affected} YouTube comments older than ${YOUTUBE_KEEP_DAYS} days`);
    const days = Number(process.env.SOCIAL_RETENTION_DAYS);
    if (!(days >= 1)) return;
    await this.logs.manager.delete(SocialMessage, olderThan(days));
    await this.logs.delete(olderThan(days));
  }

  private async handle(row: SocialEvent): Promise<void> {
    const last = row.attempts >= MAX_ATTEMPTS;
    try {
      const event: unknown = JSON.parse(row.payload);
      if (row.kind === 'comment') await this.social.handleIncomingComment(event as IncomingComment);
      else await this.inbox.handleIncomingMessage(event as IncomingMessage, { again: row.attempts > 0, last });
      await this.events.delete(row.id);
    } catch (err) {
      this.logger.error(`Social ${row.kind} ${row.id} failed (try ${row.attempts + 1}): ${errMsg(err)}`);
      if (last) await this.events.delete(row.id).catch(() => undefined);
    }
  }
}
