import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, IsNull, LessThan, Like, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { WhatsAppEvent } from './entities/whatsapp-event.entity';
import { explainDeliveryError } from '../message-costs/delivery-errors';

export type EventLevel = 'info' | 'success' | 'warning' | 'error';

export interface NewEvent {
  sessionId?: string | null;
  kind: string;
  level?: EventLevel;
  waMessageId?: string | null;
  phone?: string | null;
  summary: string;
  details?: Record<string, unknown> | null;
}

const KEEP_DAYS = 7;
const CLEAN_EVERY_MS = 86_400_000;
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/**
 * Turns one Meta webhook body into log lines: each status (sent/delivered/read/failed with price and
 * error), each incoming message, and other fields such as template approvals. `phoneNumberId` tells
 * which of our numbers it is for.
 */
export function describeWebhook(body: Record<string, unknown>): Array<NewEvent & { phoneNumberId?: string }> {
  const out: Array<NewEvent & { phoneNumberId?: string }> = [];
  const entries = Array.isArray(body.entry) ? (body.entry as Array<Record<string, unknown>>) : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? (entry.changes as Array<Record<string, unknown>>) : [];
    for (const change of changes) {
      const field = str(change.field);
      const value = (change.value ?? {}) as Record<string, unknown>;
      const phoneNumberId = str((value.metadata as Record<string, unknown> | undefined)?.phone_number_id) || undefined;

      if (field !== 'messages') {
        const event = str(value.event) || str(value.status);
        const name = str(value.message_template_name) || str(value.name);
        out.push({
          kind: `webhook.${field}`.slice(0, 40),
          level: /REJECT|DISABLE|PAUSE|FLAG/i.test(event) ? 'warning' : 'info',
          summary: `Meta: ${field}${event ? ` → ${event}` : ''}${name ? ` (${name})` : ''}`.slice(0, 300),
          details: { field, value },
          phoneNumberId,
        });
        continue;
      }

      for (const st of (Array.isArray(value.statuses) ? value.statuses : []) as Array<Record<string, unknown>>) {
        const status = str(st.status);
        const errors = Array.isArray(st.errors) ? (st.errors as Array<Record<string, unknown>>) : [];
        const err = errors[0];
        const pricing = st.pricing as Record<string, unknown> | undefined;
        const code = err ? str(err.code) : '';
        const reason = err
          ? [str(err.title) || str(err.message), str((err.error_data as Record<string, unknown> | undefined)?.details)]
              .filter(Boolean)
              .join(' — ')
          : '';
        out.push({
          kind: `status.${status || 'unknown'}`.slice(0, 40),
          level: status === 'failed' ? 'error' : status === 'delivered' || status === 'read' ? 'success' : 'info',
          waMessageId: str(st.id) || null,
          phone: str(st.recipient_id) || null,
          summary: (status === 'failed'
            ? `Failed for ${str(st.recipient_id)}: ${code ? `(${code}) ` : ''}${reason || 'no reason given'}`
            : `${status[0]?.toUpperCase() ?? ''}${status.slice(1)} — ${str(st.recipient_id)}${
                pricing ? ` · ${str(pricing.category)} · ${pricing.billable === false ? 'free' : 'billable'}` : ''
              }`
          ).slice(0, 300),
          details: {
            status,
            timestamp: st.timestamp,
            pricing,
            conversation: st.conversation,
            errors,
            ...(status === 'failed'
              ? { explanation: explainDeliveryError(code ? Number(code) : null, reason || null) }
              : {}),
          },
          phoneNumberId,
        });
      }

      for (const msg of (Array.isArray(value.messages) ? value.messages : []) as Array<Record<string, unknown>>) {
        const type = str(msg.type);
        const text =
          str((msg.text as Record<string, unknown> | undefined)?.body) ||
          str((msg.button as Record<string, unknown> | undefined)?.text) ||
          str(
            (
              (msg.interactive as Record<string, unknown> | undefined)?.button_reply as
                Record<string, unknown> | undefined
            )?.title,
          );
        out.push({
          kind: 'message.incoming',
          level: 'info',
          waMessageId: str(msg.id) || null,
          phone: str(msg.from) || null,
          summary: `Incoming ${type} from ${str(msg.from)}${text ? `: “${text.slice(0, 80)}”` : ''}`.slice(0, 300),
          details: { type, timestamp: msg.timestamp, context: msg.context },
          phoneNumberId,
        });
      }

      for (const e of (Array.isArray(value.errors) ? value.errors : []) as Array<Record<string, unknown>>) {
        out.push({
          kind: 'webhook.error',
          level: 'error',
          summary: `Meta reported an error: (${str(e.code)}) ${str(e.title) || str(e.message)}`.slice(0, 300),
          details: { error: e },
          phoneNumberId,
        });
      }
    }
  }
  return out;
}

/** Stores message/webhook log lines and reads them back. Writing never throws into the caller. */
@Injectable()
export class WhatsAppLogsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = createLogger('WhatsAppLogsService');
  private cleaner?: NodeJS.Timeout;

  constructor(@InjectRepository(WhatsAppEvent, 'data') private readonly events: Repository<WhatsAppEvent>) {}

  /** The page promises 7 days, so old rows go at start and once a day, however quiet the server is. */
  onApplicationBootstrap(): void {
    const clean = () =>
      void this.cleanup().catch(err => this.logger.warn(`Could not delete old log events: ${String(err)}`));
    clean();
    this.cleaner = setInterval(clean, CLEAN_EVERY_MS);
    this.cleaner.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleaner);
  }

  record(event: NewEvent): void {
    void this.events
      .save(
        this.events.create({
          sessionId: event.sessionId ?? null,
          kind: event.kind.slice(0, 40),
          level: event.level ?? 'info',
          waMessageId: event.waMessageId ?? null,
          phone: event.phone?.slice(0, 32) ?? null,
          summary: event.summary.slice(0, 300),
          details: event.details ?? null,
        }),
      )
      .catch(err => this.logger.warn(`Could not store log event ${event.kind}: ${String(err)}`));
  }

  async cleanup(): Promise<void> {
    await this.events.delete({ createdAt: LessThan(new Date(Date.now() - KEEP_DAYS * 86_400_000)) });
  }

  async list(opts: {
    sessionIds: string[];
    includeGlobal: boolean;
    level?: string;
    kind?: string;
    search?: string;
    sinceMinutes?: number;
    /** Only events from this moment on (ISO), for a page that already has the older ones. */
    after?: string;
    limit?: number;
  }) {
    const since = new Date(
      Math.max(Date.now() - (opts.sinceMinutes ?? KEEP_DAYS * 1440) * 60_000, opts.after ? Date.parse(opts.after) : 0),
    );
    const base = {
      createdAt: MoreThanOrEqual(since),
      ...(opts.level ? { level: opts.level } : {}),
      ...(opts.kind ? { kind: Like(`${opts.kind}%`) } : {}),
    };
    // A search is a message id or a phone number; both are exact enough to match with LIKE.
    const search = opts.search?.replace(/[%_]/g, '').trim();
    const scopes = [
      ...(opts.sessionIds.length ? [{ sessionId: In(opts.sessionIds) }] : []),
      ...(opts.includeGlobal ? [{ sessionId: IsNull() }] : []),
    ];
    if (!scopes.length) return [];
    const where = scopes.flatMap(scope =>
      search
        ? [
            { ...base, ...scope, waMessageId: Like(`%${search}%`) },
            { ...base, ...scope, phone: Like(`%${search.replace(/\D/g, '') || search}%`) },
          ]
        : [{ ...base, ...scope }],
    );
    return this.events.find({ where, order: { createdAt: 'DESC' }, take: Math.min(opts.limit ?? 200, 1000) });
  }

  /**
   * Counts over every message in the period. The rules are those of the page's message list: a refused
   * send has no message id, and a message that failed counts as failed whatever came before.
   */
  async stats(opts: { sessionIds: string[]; includeGlobal: boolean; sinceMinutes?: number }) {
    const scopes = [
      ...(opts.sessionIds.length ? ['e.sessionId IN (:...sessionIds)'] : []),
      ...(opts.includeGlobal ? ['e.sessionId IS NULL'] : []),
    ];
    const count = { total: 0, delivered: 0, read: 0, failed: 0 };
    if (scopes.length) {
      const scoped = () =>
        this.events
          .createQueryBuilder('e')
          .where(`(${scopes.join(' OR ')})`, { sessionIds: opts.sessionIds })
          .andWhere('e.createdAt >= :since', {
            since: new Date(Date.now() - (opts.sinceMinutes ?? KEEP_DAYS * 1440) * 60_000),
          });
      const had = (kind: string) => `MAX(CASE WHEN e.kind = '${kind}' THEN 1 ELSE 0 END)`;
      const perMessage = scoped()
        .select(had('status.failed'), 'failed')
        .addSelect(had('status.read'), 'seen')
        .addSelect(had('status.delivered'), 'arrived')
        .andWhere('e.waMessageId IS NOT NULL')
        .andWhere("(e.kind LIKE 'send.%' OR e.kind LIKE 'status.%')")
        .groupBy('e.waMessageId');
      const row = await this.events.manager
        .createQueryBuilder()
        .select('COUNT(*)', 'total')
        .addSelect('SUM(j.failed)', 'failed')
        .addSelect('SUM(CASE WHEN j.failed = 0 THEN j.seen ELSE 0 END)', 'read')
        .addSelect('SUM(CASE WHEN j.failed = 0 AND j.seen + j.arrived > 0 THEN 1 ELSE 0 END)', 'delivered')
        .from(`(${perMessage.getQuery()})`, 'j')
        .setParameters(perMessage.getParameters())
        .getRawOne<Record<keyof typeof count, string | number | null>>();
      const refused = await scoped().andWhere("e.kind = 'send.rejected' AND e.waMessageId IS NULL").getCount();
      count.total = Number(row?.total ?? 0) + refused;
      count.failed = Number(row?.failed ?? 0) + refused;
      count.read = Number(row?.read ?? 0);
      count.delivered = Number(row?.delivered ?? 0);
    }
    return { ...count, deliveryRate: count.total ? Math.round((count.delivered / count.total) * 100) : null };
  }

  /** When Meta last reached us at all, and with a status, for the health check. */
  async lastSeen(sessionIds: string[]) {
    const lastAccepted = await this.events.findOne({
      where: [
        { kind: Like('status.%') },
        { kind: Like('message.%') },
        { kind: And(Like('webhook.%'), Not('webhook.rejected')) },
      ],
      order: { createdAt: 'DESC' },
    });
    const lastRejected = await this.events.findOne({
      where: { kind: 'webhook.rejected' },
      order: { createdAt: 'DESC' },
    });
    const lastStatus = sessionIds.length
      ? await this.events.findOne({
          where: { sessionId: In(sessionIds), kind: Like('status.%') },
          order: { createdAt: 'DESC' },
        })
      : null;
    const dayAgo = new Date(Date.now() - 86_400_000);
    const unmatched = await this.events.count({
      where: { kind: 'webhook.unmatched', createdAt: MoreThanOrEqual(dayAgo) },
    });
    const lastUnmatched = unmatched
      ? await this.events.findOne({ where: { kind: 'webhook.unmatched' }, order: { createdAt: 'DESC' } })
      : null;
    return {
      lastWebhookAt: lastAccepted?.createdAt ?? lastRejected?.createdAt ?? null,
      lastStatusAt: lastStatus?.createdAt ?? null,
      accepted24h: Boolean(lastAccepted && lastAccepted.createdAt >= dayAgo),
      rejected24h: Boolean(lastRejected && lastRejected.createdAt >= dayAgo),
      unmatched24h: unmatched,
      lastUnmatched,
    };
  }
}
