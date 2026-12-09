import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Message } from './entities/message.entity';
import { createLogger } from '../../common/services/logger.service';
import { resolveNonNegativeIntEnv } from '../../config/configuration';

const BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Message rows keep a full base64 copy of every sent and received photo, video and document in
 * metadata.media.data, which is what fills a small database (one zip alone was 7.8 MB). After
 * MESSAGE_MEDIA_RETENTION_DAYS (default 7; 0 disables) the copy is dropped and the media is marked
 * { omitted: true }, the same marker the dashboard already shows for over-size media. Text, captions
 * and the mimetype/filename stay. On Postgres the table is then rewritten so the space is given back.
 * Runs at startup (after logging the largest tables) and daily.
 */
@Injectable()
export class MessageMediaRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('MessageMediaRetentionService');
  private timer?: ReturnType<typeof setInterval>;

  constructor(@InjectRepository(Message, 'data') private readonly messages: Repository<Message>) {}

  private get isPostgres(): boolean {
    return this.messages.manager.connection.options.type === 'postgres';
  }

  onModuleInit(): void {
    const days = resolveNonNegativeIntEnv(process.env.MESSAGE_MEDIA_RETENTION_DAYS, 7);
    const run = async (): Promise<void> => {
      if (days > 0) {
        const n = await this.stripOlderThan(days);
        if (n > 0) this.logger.log(`Removed stored media from ${n} message(s) older than ${days} day(s)`);
      }
    };
    void this.logLargestTables()
      .then(run)
      .catch(err =>
        this.logger.error('Message media retention failed', err instanceof Error ? err.stack : String(err)),
      );
    if (days <= 0) return;
    this.timer = setInterval(() => {
      run().catch(err =>
        this.logger.error('Message media retention failed', err instanceof Error ? err.stack : String(err)),
      );
    }, DAY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Drops metadata.media.data from messages older than `days`. Returns how many rows changed. */
  async stripOlderThan(days: number): Promise<number> {
    const cutoff = new Date(Date.now() - days * DAY_MS).toISOString().replace('T', ' ').replace('Z', '');
    const hasData = this.isPostgres
      ? `(m.metadata::jsonb #>> '{media,data}') IS NOT NULL`
      : `json_extract(m.metadata, '$.media.data') IS NOT NULL`;
    const strip = this.isPostgres
      ? `jsonb_set(metadata::jsonb #- '{media,data}', '{media,omitted}', 'true')::text`
      : `json_set(json_remove(metadata, '$.media.data'), '$.media.omitted', json('true'))`;

    let total = 0;
    // Bounded so a row the expression cannot change can never loop forever.
    for (let i = 0; i < 2000; i++) {
      const ids = (
        await this.messages
          .createQueryBuilder('m')
          .select('m.id', 'id')
          .where('m.createdAt < :cutoff', { cutoff })
          .andWhere(`m.metadata LIKE '%"data":"%'`)
          .andWhere(hasData)
          .limit(BATCH)
          .getRawMany<{ id: string }>()
      ).map(r => r.id);
      if (!ids.length) break;
      await this.messages
        .createQueryBuilder()
        .update()
        .set({ metadata: () => strip })
        .whereInIds(ids)
        .execute();
      total += ids.length;
    }

    if (total > 0 && this.isPostgres) {
      // Plain autovacuum only marks the space reusable; Render bills the on-disk size, so rewrite.
      await this.messages
        .query('VACUUM FULL messages')
        .catch(err =>
          this.logger.warn(`VACUUM FULL messages failed: ${err instanceof Error ? err.message : String(err)}`),
        );
    }
    return total;
  }

  /** Logs the ten largest tables so a full database can be diagnosed from the server logs. */
  async logLargestTables(): Promise<void> {
    try {
      if (this.isPostgres) {
        const [{ size }]: { size: string }[] = await this.messages.query(
          `SELECT pg_database_size(current_database())::bigint AS size`,
        );
        const rows: { name: string; bytes: string }[] = await this.messages.query(
          `SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            ORDER BY bytes DESC LIMIT 10`,
        );
        this.logger.log(
          `Database size ${mb(size)}; largest tables: ${rows.map(r => `${r.name} ${mb(r.bytes)}`).join(', ')}`,
        );
      } else {
        const rows: { name: string; bytes: number }[] = await this.messages.query(
          `SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 10`,
        );
        this.logger.log(`Largest tables: ${rows.map(r => `${r.name} ${mb(r.bytes)}`).join(', ')}`);
      }
    } catch (err) {
      // dbstat is optional in SQLite builds; the report is diagnostic only.
      this.logger.debug(`Table size report unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

const mb = (bytes: string | number): string => `${(Number(bytes) / 1048576).toFixed(1)} MB`;
