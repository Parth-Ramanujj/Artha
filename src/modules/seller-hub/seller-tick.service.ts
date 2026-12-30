import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createLogger } from '../../common/services/logger.service';

const EVERY_MS = 60_000;

/** The background work of the Seller Hub: once a minute, one task after the other. */
@Injectable()
export class SellerTickService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('SellerTickService');
  private readonly tasks: { name: string; run: (now: Date) => Promise<unknown> }[] = [];
  private timer?: NodeJS.Timeout;
  private running: Promise<void> | null = null;

  onModuleInit() {
    this.timer = setInterval(() => void this.runAll(), EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Call it in onModuleInit. A task must skip suspended businesses and ended plans itself. */
  add(name: string, run: (now: Date) => Promise<unknown>): void {
    this.tasks.push({ name, run });
  }

  /** The timer and the cron address both call this; while it runs, a second call waits for the same run. */
  runAll(): Promise<void> {
    this.running ??= this.each().finally(() => (this.running = null));
    return this.running;
  }

  private async each(): Promise<void> {
    for (const { name, run } of this.tasks) {
      try {
        await run(new Date());
      } catch (err) {
        this.logger.error(`${name} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
