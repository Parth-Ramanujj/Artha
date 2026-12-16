import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { createLogger } from '../../common/services/logger.service';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { CloudApiAdapter } from '../../engine/adapters/cloud-api.adapter';
import { WhatsAppLogsService, describeWebhook } from '../whatsapp-logs/whatsapp-logs.service';
import { WaBusinessService } from '../wa-business/wa-business.service';

const REJECTED_LOG_EVERY_MS = 60 * 60_000;

const objects = (v: unknown) => (Array.isArray(v) ? (v as Array<Record<string, unknown>>).filter(Boolean) : []);

@Injectable()
export class CloudApiWebhookService {
  private readonly logger = createLogger('CloudApiWebhookService');
  private readonly appSecret: string;
  /**
   * The WhatsApp account (WABA) of each number as Meta reports it. Preferred over the configured id,
   * which can be missing or just the server-wide default.
   */
  private readonly wabaByPhoneId = new Map<string, string>();
  private readonly rejectedLoggedAt = new Map<string, number>();

  constructor(
    private readonly configService: ConfigService,
    private readonly engineRegistry: EngineRegistry,
    @Optional() private readonly logs?: WhatsAppLogsService,
    @Optional() private readonly waBusiness?: WaBusinessService,
  ) {
    this.appSecret = this.configService.get<string>('engine.cloudApi.appSecret') ?? '';
  }

  validateSignature(rawBody: Buffer, signature: string | undefined): boolean {
    return this.signatureProblem(rawBody, signature) === null;
  }

  /** Why Meta's X-Hub-Signature-256 does not check out, in words for the logs; null when it does. */
  signatureProblem(rawBody: Buffer, signature: string | undefined): string | null {
    if (!this.appSecret) {
      if (process.env.NODE_ENV === 'production') {
        return 'CLOUD_API_APP_SECRET is not set on the server, so production rejects unsigned webhooks.';
      }
      return null;
    }
    if (!signature) return 'Meta sent no X-Hub-Signature-256 header.';

    const expectedSignature = 'sha256=' + crypto.createHmac('sha256', this.appSecret).update(rawBody).digest('hex');

    const sigBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return 'The signature does not match CLOUD_API_APP_SECRET — it is probably the secret of a different Meta app.';
    }
    return null;
  }

  /**
   * A webhook we refused, so the logs show Meta did reach us. Once an hour per reason: anyone can post
   * here without a key, so a row per request would let strangers fill the log.
   */
  recordRejected(reason: string, body: Record<string, unknown>): void {
    const now = Date.now();
    if (now - (this.rejectedLoggedAt.get(reason) ?? -Infinity) < REJECTED_LOG_EVERY_MS) return;
    this.rejectedLoggedAt.set(reason, now);
    this.logger.warn(`Cloud API webhook rejected: ${reason}`, { action: 'cloud_api_webhook_sig_failed' });
    this.logs?.record({
      kind: 'webhook.rejected',
      level: 'error',
      summary: `Webhook from Meta rejected: ${reason}`,
      details: { reason, fields: describeWebhook(body).map(e => e.kind) },
    });
  }

  /**
   * Meta may batch several accounts (entries) and numbers (changes) into one delivery, so each change
   * is routed on its own: by its phone number id, or by WhatsApp account for account-level events.
   */
  dispatchToAdapters(body: Record<string, unknown>): void {
    const routed: Array<{ body: Record<string, unknown>; sessionIds: string[] }> = [];

    for (const entry of objects(body.entry)) {
      for (const change of objects(entry.changes)) {
        const value = change.value as { metadata?: { phone_number_id?: string } } | undefined;
        const phoneNumberId = value?.metadata?.phone_number_id;
        const single = { ...body, entry: [{ ...entry, changes: [change] }] };
        const matched: string[] = [];

        for (const [sessionId, engine] of this.engineRegistry.entries()) {
          if (!(engine instanceof CloudApiAdapter) || !this.isFor(engine, phoneNumberId, entry.id)) continue;
          matched.push(sessionId);
          engine.dispatchWebhookPayload(single);
        }

        this.recordEvents(single, phoneNumberId, matched);
        routed.push({ body: single, sessionIds: matched });
      }
    }

    void this.notifyBusinessTools(routed);
  }

  private isFor(engine: CloudApiAdapter, phoneNumberId: string | undefined, wabaId: unknown): boolean {
    const own = engine.getPhoneNumberId();
    if (!phoneNumberId) return !!wabaId && (this.wabaByPhoneId.get(own) ?? engine.getWabaId()) === wabaId;
    if (own !== phoneNumberId) return false;
    if (typeof wabaId === 'string') this.wabaByPhoneId.set(own, wabaId);
    return true;
  }

  /** One at a time, so a call's "connect" and "terminate" from the same delivery stay in order. */
  private async notifyBusinessTools(routed: Array<{ body: Record<string, unknown>; sessionIds: string[] }>) {
    for (const r of routed) await this.waBusiness?.onWebhook(r.body, r.sessionIds);
  }

  private recordEvents(body: Record<string, unknown>, phoneNumberId: string | undefined, matched: string[]): void {
    if (!this.logs) return;
    if (phoneNumberId && matched.length === 0) {
      const known = [...this.engineRegistry.entries()]
        .filter(([, e]) => e instanceof CloudApiAdapter)
        .map(([id, e]) => ({ sessionId: id, phoneNumberId: (e as CloudApiAdapter).getPhoneNumberId() }));
      this.logs.record({
        kind: 'webhook.unmatched',
        level: 'error',
        summary: known.length
          ? `Webhook for phone number id ${phoneNumberId}, but no connected number has that id — it was ignored.`
          : `Webhook for phone number id ${phoneNumberId}, but no official (Cloud API) number is running — it was ignored.`,
        details: { phoneNumberId, connected: known, fields: describeWebhook(body).map(e => e.kind) },
      });
    }
    for (const event of describeWebhook(body)) {
      const { phoneNumberId: _id, ...rest } = event;
      this.logs.record({ ...rest, sessionId: matched[0] ?? null });
    }
  }
}
