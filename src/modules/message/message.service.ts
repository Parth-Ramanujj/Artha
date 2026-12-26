import { Injectable, BadRequestException, HttpException, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm';
import { SessionService } from '../session/session.service';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { MessageProjector } from '../session/message-projector.service';
import {
  SendTextMessageDto,
  SendMediaMessageDto,
  SendAudioMessageDto,
  SendInteractiveMessageDto,
  MessageResponseDto,
} from './dto';
import { SendTemplateMessageDto } from './dto/send-template.dto';
import { assertBase64WithinMediaCap, stripBase64DataUri } from './media-cap.util';
import { inlineMediaBase64, withMediaUrls } from './message-media-url.util';
import { MediaInput, IWhatsAppEngine, MessageResult } from '../../engine/interfaces/whatsapp-engine.interface';
import { CloudApiAdapter } from '../../engine/adapters/cloud-api.adapter';
import { Message, MessageDirection, MessageStatus } from './entities/message.entity';
import { HookManager, applySendingGate } from '../../core/hooks';
import { TemplateService } from '../template/template.service';
import { renderTemplate } from '../../common/utils/template-render';
import { createLogger } from '../../common/services/logger.service';
import { SsrfBlockedError, SSRF_BLOCKED_CLIENT_MESSAGE } from '../../common/security/ssrf-guard';
import { parseWaId, ensureNeutralJid } from '../../engine/identity/wa-id';
import { resolveFeatureFlags } from '../../config/feature-flags';
import { LidMappingStoreService } from '../../engine/identity/lid-mapping-store.service';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { templateVariableNames } from '../message-studio/meta-template-payload';
import { writeMessagesXlsx } from './message-export';
import { shrinkVideo } from './shrink-video';
import type { Writable } from 'stream';

export interface GetMessagesOptions {
  chatId?: string;
  /** Filter by sender. A phone matches stored `@c.us`/`@s.whatsapp.net` ids AND any lid resolving to it. Group messages match on `author` (the real sender) as well as `from` (which holds the group JID). */
  from?: string;
  limit?: number;
  offset?: number;
  /** Replace inline base64 attachments with a `url` to GET …/messages/:id/media (opt-in; default inline). */
  omitMedia?: boolean;
}

/** Default cap on a rendered template's final text; overridable via TEMPLATE_RENDER_MAX_CHARS. */
export const DEFAULT_TEMPLATE_RENDER_MAX_CHARS = 64 * 1024;

/**
 * Outbound sends are executed directly against the WhatsApp engine, not via a BullMQ queue.
 *
 * The engine is single-threaded per session (a Puppeteer page for the whatsapp-web.js adapter, a
 * single socket for Baileys) and is therefore itself the serialization point for that session's
 * outbound traffic. Routing sends through a queue would add request latency and a Redis hard
 * dependency to the hot path for no throughput benefit — the engine cannot go faster than it
 * already does. BullMQ is reserved for genuine side-effects that benefit from durable
 * retry/back-pressure (webhook delivery, integration ingress); see `QUEUE_NAMES` in
 * `queue-names.ts`, which intentionally defines no MESSAGE queue.
 *
 * Backpressure is applied at the edges instead: bulk sends self-throttle via
 * `delayBetweenMessages` (default 3s) and a per-process concurrent-batch cap (see
 * `BulkMessageService`), and the global throttler enforces per-key rate limits.
 */
/** An approved Meta template with the blanks a send must fill: body variables ("1", "2" … or names) and the header's. */
export interface ApprovedTemplate {
  name: string;
  language: string;
  category: string;
  body: string;
  named: boolean;
  vars: string[];
  headerFormat: string;
  headerVar: string;
}

/** What a Meta template send needs; `vars` fills the template's own blanks when no components are given. */
interface MetaTemplateSend {
  chatId: string;
  templateName: string;
  language?: string;
  components?: Array<Record<string, unknown>>;
  vars: Record<string, string>;
}

const TEMPLATE_CACHE_MS = 5 * 60_000;

/** The body component for `vars`, in the order and with the names the template has. */
function bodyFromVars(
  template: ApprovedTemplate | undefined,
  vars: Record<string, string>,
): Array<Record<string, unknown>> | undefined {
  const given = Object.keys(vars);
  const needed = template?.vars ?? given;
  const missing = needed.filter(v => !String(vars[v] ?? '').trim());
  // Callers may use their own words for a numbered template's blanks; then the given order decides.
  const ownWords = !template?.named && given.length === needed.length && !given.some(k => needed.includes(k));
  if (missing.length && !ownWords) {
    throw new BadRequestException(`Template "${template?.name}" needs a value for: ${missing.join(', ')}`);
  }
  const keys = ownWords ? given : needed;
  if (!keys.length) return undefined;
  const parameters = keys.map(k => ({
    type: 'text',
    text: String(vars[k]),
    ...(template?.named ? { parameter_name: k } : {}),
  }));
  return [{ type: 'body', parameters }];
}

/** The text the customer sees, for the chat history. */
function templateText(
  template: ApprovedTemplate | undefined,
  name: string,
  components: Array<Record<string, unknown>> | undefined,
): string {
  if (!template?.body) return `[template: ${name}]`;
  const body = components?.find(c => String(c.type).toLowerCase() === 'body');
  const params = Array.isArray(body?.parameters)
    ? (body.parameters as Array<{ text?: string; parameter_name?: string }>)
    : [];
  return renderTemplate(
    template.body,
    Object.fromEntries(params.map((p, i) => [p.parameter_name ?? template.vars[i], p.text ?? ''])),
  );
}

export type UploadKind = 'image' | 'video' | 'audio' | 'document';

/** Meta's limits per kind on official numbers. A document is not a way round them: Meta's document
 * types are PDF and office files only, and it refuses an MP4 sent as one (error 100). */
export const OFFICIAL_MEDIA_MAX_BYTES = { image: 5 * 1024 * 1024, video: 16 * 1024 * 1024, audio: 16 * 1024 * 1024 };

export function uploadKind(mimetype: string): UploadKind {
  const kind = /^(image|video|audio)\//.exec(mimetype)?.[1] as UploadKind | undefined;
  return !kind || (kind === 'image' && /svg|gif/.test(mimetype)) ? 'document' : kind;
}

@Injectable()
export class MessageService {
  private readonly logger = createLogger('MessageService');
  private readonly templateCache = new Map<string, { at: number; templates: ApprovedTemplate[] }>();

  constructor(
    @InjectRepository(Message, 'data')
    private readonly messageRepository: Repository<Message>,
    private readonly sessionService: SessionService,
    private readonly engines: EngineRegistry,
    private readonly messageProjector: MessageProjector,
    private readonly hookManager: HookManager,
    private readonly templateService: TemplateService,
    private readonly lidMappingStore: LidMappingStoreService,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  /** Every stored message of this number as one .xlsx, streamed to `out`. */
  exportMessagesXlsx(sessionId: string, out: Writable): Promise<void> {
    return writeMessagesXlsx(this.messageRepository, sessionId, out);
  }

  async sendText(sessionId: string, dto: SendTextMessageDto): Promise<MessageResponseDto> {
    dto.chatId = ensureNeutralJid(dto.chatId);
    const finalDto = await this.applySendingGate(sessionId, 'text', dto);

    const engine = this.getEngine(sessionId);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: finalDto.text,
      type: 'text',
    });

    // Opt-in humanising "typing…" pause before the actual send (anti-automation signal).
    await this.simulateTypingIfEnabled(engine, finalDto.chatId, finalDto.text);

    let result: MessageResult;
    try {
      // Keep the 2-arg call shape for plain sends; only pass mentions when the caller supplied any.
      result = finalDto.mentions?.length
        ? await engine.sendTextMessage(finalDto.chatId, finalDto.text, finalDto.mentions)
        : await engine.sendTextMessage(finalDto.chatId, finalDto.text);
    } catch (error) {
      // The SEND itself failed — mark FAILED + fire message:failed (a post-send persistence fault is
      // handled separately by persistSentState and must NOT land here).
      return this.failSend(sessionId, 'text', message, finalDto, error);
    }

    // Note: the `message:sent` hook is emitted solely by SessionService.onMessageCreate (engine
    // `message_create`) with a consistent IncomingMessage payload for ALL sends (text, media,
    // and phone-composed), so it is intentionally not fired here to avoid a double dispatch.
    return this.persistSentState(message, result);
  }

  /**
   * Send a Cloud API `interactive` message (buttons, list, flow). Engines without it (WhatsApp Web,
   * Baileys) get a 400 so callers can fall back to plain text.
   */
  async sendInteractive(sessionId: string, dto: SendInteractiveMessageDto): Promise<MessageResponseDto> {
    dto.chatId = ensureNeutralJid(dto.chatId);
    const finalDto = await this.applySendingGate(sessionId, 'interactive', dto);
    const engine = this.getEngine(sessionId) as {
      sendInteractiveMessage?: (chatId: string, interactive: Record<string, unknown>) => Promise<MessageResult>;
    };
    if (typeof engine.sendInteractiveMessage !== 'function') {
      throw new BadRequestException('This WhatsApp number cannot send buttons or forms (official Cloud API only).');
    }
    const bodyText = (finalDto.interactive?.body as { text?: unknown } | undefined)?.text;
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: typeof bodyText === 'string' ? bodyText : '[interactive]',
      type: 'text',
    });
    let result: MessageResult;
    try {
      result = await engine.sendInteractiveMessage(finalDto.chatId, finalDto.interactive);
    } catch (error) {
      return this.failSend(sessionId, 'interactive', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  /**
   * Run the pre-send `message:sending` plugin gate for one outbound message and return the
   * (possibly plugin-modified) input, or throw BadRequestException if a plugin blocked the send.
   * Centralised so EVERY public sender — text, media, extended (location/contact/poll/sticker/
   * reply/forward) and edit — passes through the same moderation chokepoint, instead of only
   * `sendText`. The implementation is shared with StatusService via core/hooks/sending-gate.
   */
  private applySendingGate<T extends object>(sessionId: string, type: string, input: T): Promise<T> {
    return applySendingGate(this.hookManager, sessionId, type, input, 'MessageService');
  }

  /**
   * Mark a send as FAILED, fire the `message:failed` plugin hook, then throw a client-facing error.
   * Centralised so failure notifications cover every sender (previously only `sendText` fired
   * `message:failed`; media/extended sends failed silently to plugins). The post-send persistence-fault
   * path (persistSentState) deliberately does NOT route here — a message the engine already accepted
   * must never be reported as a send failure.
   */
  private async failSend(
    sessionId: string,
    type: string,
    message: Message,
    input: unknown,
    error: unknown,
  ): Promise<never> {
    await this.saveFailedMessage(message);
    // Sanitize the hook payload: an SSRF block's raw .message names the resolved internal address
    // (a recon/DNS-rebind oracle) — the client-facing throw below already maps it to a generic
    // message via toClientFacingError, and the message:failed hook must not expose more than the
    // client sees. Now that every media/extended sender routes here, this is the chokepoint that
    // keeps SSRF detail out of plugin hands (bulk does the same via sanitizeBatchError).
    const hookError =
      error instanceof SsrfBlockedError
        ? SSRF_BLOCKED_CLIENT_MESSAGE
        : error instanceof Error
          ? error.message
          : String(error);
    await this.hookManager.execute(
      'message:failed',
      { sessionId, error: hookError, input, type },
      { sessionId, source: 'MessageService' },
    );
    throw this.toClientFacingError(error);
  }

  /**
   * Resolve a stored template, render its body (with optional header/footer
   * flattened using newlines) using the supplied variables, and delegate to the
   * existing {@link sendText} path so plugin hooks, persistence, and status
   * tracking are reused. Throws NotFoundException when the template cannot be
   * resolved by id or name.
   *
   * The FINAL rendered text is capped at template.renderMaxChars (default 64 KiB): caller-supplied
   * variables can inflate a small template unboundedly, so an over-cap render is rejected with a
   * 400 naming the limit rather than truncated silently or pushed to the engine/DB as-is.
   */
  async sendTemplate(sessionId: string, dto: SendTemplateMessageDto): Promise<MessageResponseDto> {
    dto.chatId = ensureNeutralJid(dto.chatId);
    const engine = this.getEngine(sessionId);

    // Meta templates (Cloud API): when the caller names a language or components, or when the name is
    // not a saved message. A saved message always goes out as its own text, below.
    if (typeof engine.sendTemplateMessage === 'function') {
      const template = await this.templateService
        .resolve(sessionId, {
          templateId: dto.templateId,
          templateName: dto.templateName,
        })
        .catch((err: unknown) => {
          if (err instanceof NotFoundException) return null;
          throw err;
        });

      const templateName = template?.name || dto.templateName || '';
      if (templateName && (!template || dto.language || dto.components)) {
        return this.sendMetaTemplate(sessionId, {
          chatId: dto.chatId,
          templateName,
          language: dto.language,
          components: dto.components,
          vars: dto.vars ?? dto.variables ?? {},
        });
      }
    }

    const template = await this.templateService.resolve(sessionId, {
      templateId: dto.templateId,
      templateName: dto.templateName,
    });

    const vars = dto.vars ?? dto.variables ?? {};
    const segments = [template.header, template.body, template.footer]
      .filter((segment): segment is string => segment != null && segment.length > 0)
      .map(segment => renderTemplate(segment, vars));
    const text = segments.join('\n\n');

    const maxChars =
      this.configService?.get<number>('template.renderMaxChars', DEFAULT_TEMPLATE_RENDER_MAX_CHARS) ??
      DEFAULT_TEMPLATE_RENDER_MAX_CHARS;
    if (text.length > maxChars) {
      throw new BadRequestException(
        `Rendered template is ${text.length} characters, over the ${maxChars}-character limit`,
      );
    }

    return this.sendText(sessionId, { chatId: dto.chatId, text });
  }

  /** Sends a Meta-approved template through the same gate, history and failure handling as sendText. */
  private async sendMetaTemplate(sessionId: string, dto: MetaTemplateSend): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'template', dto);
    const engine = this.getEngine(sessionId);
    const sameName = (await this.templatesForSend(sessionId)).filter(t => t.name === finalDto.templateName);
    const template = finalDto.language
      ? sameName.find(t => t.language === finalDto.language)
      : (sameName.find(t => t.language === 'en_US') ?? (sameName.length === 1 ? sameName[0] : undefined));
    const components = finalDto.components ?? bodyFromVars(template, finalDto.vars);

    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: templateText(template, finalDto.templateName, components),
      type: 'text',
    });
    let result: MessageResult;
    try {
      result = await engine.sendTemplateMessage!(
        finalDto.chatId,
        finalDto.templateName,
        finalDto.language ?? template?.language ?? 'en_US',
        components,
      );
    } catch (error) {
      return this.failSend(sessionId, 'template', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  /** Meta's template list, kept for a few minutes. Empty when it cannot be read: Meta then judges the send. */
  private async templatesForSend(sessionId: string): Promise<ApprovedTemplate[]> {
    const cached = this.templateCache.get(sessionId);
    if (cached && Date.now() - cached.at < TEMPLATE_CACHE_MS) return cached.templates;
    const templates = await this.approvedTemplates(sessionId).catch((err: unknown) => {
      this.logger.warn(
        `Could not read the templates of ${sessionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    });
    this.templateCache.set(sessionId, { at: Date.now(), templates: templates ?? [] });
    return templates ?? [];
  }

  async sendImage(sessionId: string, dto: SendMediaMessageDto): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'image', dto);
    const engine = this.getEngine(sessionId);
    const media = this.buildMediaInput(finalDto);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: finalDto.caption || '',
      type: 'image',
      metadata: {
        media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
      },
    });

    let result: MessageResult;
    try {
      result = await engine.sendImageMessage(finalDto.chatId, media);
    } catch (error) {
      return this.failSend(sessionId, 'image', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async sendVideo(sessionId: string, dto: SendMediaMessageDto): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'video', dto);
    const engine = this.getEngine(sessionId);
    const media = this.buildMediaInput(finalDto);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: finalDto.caption || '',
      type: 'video',
      metadata: {
        media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
      },
    });

    let result: MessageResult;
    try {
      result = await engine.sendVideoMessage(finalDto.chatId, media);
    } catch (error) {
      return this.failSend(sessionId, 'video', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  /**
   * Sends a file uploaded as multipart (up to 100 MB, kept out of the JSON body). On official numbers a
   * video over Meta's 16 MB is re-encoded to fit; a photo over 5 MB or audio over 16 MB is refused with
   * the reason. The bytes are not stored with the message, only its name and type.
   */
  async sendUploadedFile(
    sessionId: string,
    dto: { chatId: string; caption?: string },
    file: { buffer: Buffer; mimetype: string; originalname: string },
  ): Promise<MessageResponseDto & { sentAs: UploadKind; shrunk?: boolean }> {
    const engine = this.getEngine(sessionId);
    const sentAs = uploadKind(file.mimetype);
    let mimetype = file.mimetype || 'application/octet-stream';
    let data = file.buffer;
    let shrunk = false;
    if (engine instanceof CloudApiAdapter && sentAs !== 'document' && data.length > OFFICIAL_MEDIA_MAX_BYTES[sentAs]) {
      if (sentAs !== 'video') {
        throw new BadRequestException(
          sentAs === 'image'
            ? 'WhatsApp takes photos up to 5 MB on official numbers. Make the photo smaller, or send it as a PDF.'
            : 'WhatsApp takes audio up to 16 MB on official numbers. Send a shorter or smaller file.',
        );
      }
      try {
        data = await shrinkVideo(data);
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : String(error));
      }
      this.logger.log(`send-file: video ${file.buffer.length} -> ${data.length} bytes for Meta's 16 MB cap`);
      mimetype = 'video/mp4';
      shrunk = true;
    }
    // The name goes into a multipart header on the way to Meta: no quotes or line breaks.
    const filename = file.originalname.replace(/["\\\r\n]/g, '_') || 'file';
    const finalDto = await this.applySendingGate(sessionId, sentAs, {
      chatId: dto.chatId,
      caption: dto.caption,
      mimetype,
      filename,
    });
    const media: MediaInput = {
      mimetype,
      data,
      filename: finalDto.filename ?? filename,
      caption: finalDto.caption,
    };
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: finalDto.caption || (sentAs === 'document' ? media.filename : '') || '',
      type: sentAs,
      metadata: { media: { mimetype, filename: media.filename, size: data.length } },
    });
    const send = {
      image: () => engine.sendImageMessage(finalDto.chatId, media),
      video: () => engine.sendVideoMessage(finalDto.chatId, media),
      audio: () => engine.sendAudioMessage(finalDto.chatId, media),
      document: () => engine.sendDocumentMessage(finalDto.chatId, media),
    }[sentAs];
    let result: MessageResult;
    try {
      result = await send();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`send-file (${sentAs}, ${data.length} bytes) failed: ${reason}`);
      // Say why: a network or engine error would otherwise reach the page as a bare 500.
      const shown =
        error instanceof HttpException ? error : new BadRequestException(`WhatsApp did not take the file: ${reason}`);
      return this.failSend(sessionId, sentAs, message, finalDto, shown);
    }
    return { ...(await this.persistSentState(message, result)), sentAs, ...(shrunk ? { shrunk } : {}) };
  }

  async sendAudio(sessionId: string, dto: SendAudioMessageDto): Promise<MessageResponseDto> {
    // Label a PTT send 'voice' in the gate (not 'audio') so message:sending, message:failed, and the
    // persisted row all carry the same type for one outbound voice note — failSend and the saved row
    // already use `finalDto.ptt ? 'voice' : 'audio'`.
    const finalDto = await this.applySendingGate(sessionId, dto.ptt ? 'voice' : 'audio', dto);
    const engine = this.getEngine(sessionId);
    // Voice notes need a real audio codec; default to ogg/opus when the caller omits a mimetype so the
    // wire message and the persisted record agree. Resolved BEFORE buildMediaInput so its base64
    // mimetype guard sees the effective type. buildMediaInput itself stays generic (shared by all media).
    const audioDto =
      finalDto.ptt && !finalDto.mimetype ? { ...finalDto, mimetype: 'audio/ogg; codecs=opus' } : finalDto;
    const media = this.buildMediaInput(audioDto);
    media.ptt = finalDto.ptt;

    // Save message as pending BEFORE sending. A PTT send is a 'voice' note (matches inbound
    // classification, the outbound webhook echo, stats, and the dashboard), not a plain 'audio' file.
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      type: finalDto.ptt ? 'voice' : 'audio',
      metadata: {
        media: { mimetype: audioDto.mimetype, filename: finalDto.filename, data: media.data },
      },
    });

    let result: MessageResult;
    try {
      result = await engine.sendAudioMessage(finalDto.chatId, media);
    } catch (error) {
      return this.failSend(sessionId, finalDto.ptt ? 'voice' : 'audio', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async sendDocument(sessionId: string, dto: SendMediaMessageDto): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'document', dto);
    const engine = this.getEngine(sessionId);
    const media = this.buildMediaInput(finalDto);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: finalDto.caption || finalDto.filename || '',
      type: 'document',
      metadata: {
        media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
      },
    });

    let result: MessageResult;
    try {
      result = await engine.sendDocumentMessage(finalDto.chatId, media);
    } catch (error) {
      return this.failSend(sessionId, 'document', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  /**
   * Get message history for a session
   */
  async getMessages(
    sessionId: string,
    options: GetMessagesOptions = {},
  ): Promise<{ messages: Message[]; total: number }> {
    const { chatId, from } = options;
    // Sanitize pagination: a non-finite limit/offset — e.g. `?limit=abc` -> NaN —
    // must never reach TypeORM's take()/skip(). Clamp to sane bounds; fall back to defaults.
    const rawLimit = options.limit;
    const rawOffset = options.offset;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;
    const offset = typeof rawOffset === 'number' && Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0;

    const query = this.messageRepository
      .createQueryBuilder('message')
      .where('message.sessionId = :sessionId', { sessionId })
      .orderBy('message.createdAt', 'DESC')
      .skip(offset)
      .take(limit);

    if (chatId) {
      // Match across dialects: a stored chatId may be `@s.whatsapp.net` (e.g. an outbound send addressed
      // by a raw engine id) while the caller filters by the neutral `@c.us` from the chat list - same
      // chat, different dialect. Resolving both sides through the table keeps them equal.
      query.andWhere('message.chatId IN (:...chatIds)', { chatIds: this.resolveJidCandidates(chatId) });
    }

    if (from) {
      // Resolve the filter through the lid->phone table so a phone matches not just the stored
      // `<phone>@c.us` id but also any lid that resolves to the same person - turning the prior
      // silent miss (a lid-stored author vs a phone filter) into a hit.
      // A group message stores the real sender in `author` (`from` holds the group JID), so match
      // BOTH columns against the same candidate set or the filter skips every group message the
      // person wrote. Query plan: neither `from` nor `author` is indexed - the predicate applies
      // within the (sessionId, createdAt)-narrowed scan exactly as the from-only filter did, so the
      // OR costs nothing the old plan didn't already pay. No new index: per-session narrowing
      // dominates selectivity and a single btree cannot serve an OR across two columns anyway.
      const froms = this.resolveJidCandidates(from);
      query.andWhere('(message.from IN (:...froms) OR message.author IN (:...authorFroms))', {
        froms,
        authorFroms: froms,
      });
    }

    const [messages, total] = await query.getManyAndCount();
    return { messages: options.omitMedia ? withMediaUrls(sessionId, messages) : messages, total };
  }

  /** Decoded bytes of one stored attachment, scoped to its session so a key can't read another session's media. */
  async getMessageMedia(sessionId: string, messageId: string): Promise<{ buffer: Buffer; mimetype: string }> {
    const message = await this.messageRepository.findOne({ where: { id: messageId, sessionId } });
    const base64 = message ? inlineMediaBase64(message) : undefined;
    if (!message || !base64) throw new NotFoundException('No stored media for this message');
    const mimetype = (message.metadata as { media?: { mimetype?: string } }).media?.mimetype;
    return { buffer: Buffer.from(base64, 'base64'), mimetype: mimetype || 'application/octet-stream' };
  }

  /**
   * Expand a user JID filter into every stored id that refers to the same person: the literal input
   * (so an exact lid filter still matches), the user-part in both user dialects (`@c.us` /
   * `@s.whatsapp.net`), and every lid the resolution table maps to that phone.
   *
   * Scoped by chat kind. For a non-user kind (group/status/newsletter/broadcast) the stored id can
   * only ever be the literal JID, so no candidates are generated: expanding a group or channel id's
   * digits into the user dialects (or probing the lid table with them) could mis-resolve the filter
   * onto an unrelated entity whose phone digits happen to match — fail closed on the literal id.
   * A `@lid` input forward-resolves to its phone instead of minting `<lid-digits>@c.us` (the lid's
   * digits are NOT a phone), so rows stored under the resolved form still match a raw-lid filter.
   */
  private resolveJidCandidates(value: string): string[] {
    const parsed = parseWaId(value);
    if (parsed.kind !== 'user' && parsed.kind !== 'lid' && parsed.kind !== 'unknown') {
      return [value];
    }
    if (parsed.kind === 'lid') {
      const candidates = new Set<string>([value]);
      const resolved = this.lidMappingStore.getCached(parsed.userPart);
      if (resolved) {
        candidates.add(`${resolved}@c.us`);
        candidates.add(`${resolved}@s.whatsapp.net`);
      }
      return [...candidates];
    }
    const phone = parsed.userPart;
    const candidates = new Set<string>([value, `${phone}@c.us`, `${phone}@s.whatsapp.net`]);
    for (const lid of this.lidMappingStore.lidsForPhone(phone)) {
      candidates.add(`${lid}@lid`);
    }
    return [...candidates];
  }

  // ========== Phase 3: Extended Messaging ==========

  async sendLocation(
    sessionId: string,
    dto: { chatId: string; latitude: number; longitude: number; description?: string; address?: string },
  ): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'location', dto);
    const engine = this.getEngine(sessionId);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: `📍 ${finalDto.description || 'Location'}`,
      type: 'location',
    });

    let result: MessageResult;
    try {
      result = await engine.sendLocationMessage(finalDto.chatId, {
        latitude: finalDto.latitude,
        longitude: finalDto.longitude,
        description: finalDto.description,
        address: finalDto.address,
      });
    } catch (error) {
      return this.failSend(sessionId, 'location', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async sendContact(
    sessionId: string,
    dto: { chatId: string; contactName: string; contactNumber: string },
  ): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'contact', dto);
    const engine = this.getEngine(sessionId);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: `📇 ${finalDto.contactName}`,
      type: 'contact',
    });

    let result: MessageResult;
    try {
      result = await engine.sendContactMessage(finalDto.chatId, {
        name: finalDto.contactName,
        number: finalDto.contactNumber,
      });
    } catch (error) {
      return this.failSend(sessionId, 'contact', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async sendPoll(
    sessionId: string,
    dto: { chatId: string; name: string; options: string[]; allowMultipleAnswers?: boolean },
  ): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'poll', dto);
    const engine = this.getEngine(sessionId);

    // Save message as pending BEFORE sending. A poll has no plain-text body, so store the
    // question — that keeps the message history readable.
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: `📊 ${finalDto.name}`,
      type: 'poll',
    });

    let result: MessageResult;
    try {
      result = await engine.sendPollMessage(finalDto.chatId, {
        name: finalDto.name,
        options: finalDto.options,
        allowMultipleAnswers: finalDto.allowMultipleAnswers === true,
      });
    } catch (error) {
      return this.failSend(sessionId, 'poll', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async sendSticker(sessionId: string, dto: SendMediaMessageDto): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'sticker', dto);
    const engine = this.getEngine(sessionId);
    const media = this.buildMediaInput(finalDto);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      type: 'sticker',
      metadata: {
        media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
      },
    });

    let result: MessageResult;
    try {
      result = await engine.sendStickerMessage(finalDto.chatId, media);
    } catch (error) {
      return this.failSend(sessionId, 'sticker', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async reply(
    sessionId: string,
    dto: { chatId: string; quotedMessageId: string; text: string },
  ): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'reply', dto);
    const engine = this.getEngine(sessionId);

    // Resolve the quoted message body (best-effort) so the dashboard can render the reply preview.
    let quotedBody = '';
    try {
      const quoted = await this.messageRepository.findOne({
        where: { sessionId, waMessageId: finalDto.quotedMessageId },
      });
      quotedBody = quoted?.body || '';
    } catch (err) {
      this.logger.warn(`Failed to resolve quoted message ${finalDto.quotedMessageId}`, { error: String(err) });
    }

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.chatId,
      body: finalDto.text,
      type: 'text',
      metadata: {
        quotedMessage: { id: finalDto.quotedMessageId, body: quotedBody },
      },
    });

    let result: MessageResult;
    try {
      result = await engine.replyToMessage(finalDto.chatId, finalDto.quotedMessageId, finalDto.text);
    } catch (error) {
      return this.failSend(sessionId, 'reply', message, finalDto, error);
    }
    return this.persistSentState(message, result);
  }

  async forward(
    sessionId: string,
    dto: { fromChatId: string; toChatId: string; messageId: string },
  ): Promise<MessageResponseDto> {
    const finalDto = await this.applySendingGate(sessionId, 'forward', dto);
    const engine = this.getEngine(sessionId);

    // Save message as pending BEFORE sending
    const message = await this.saveOutgoingMessage(sessionId, {
      chatId: finalDto.toChatId,
      body: '[Forwarded]',
      type: 'forward',
    });

    let result: MessageResult;
    try {
      result = await engine.forwardMessage(finalDto.fromChatId, finalDto.toChatId, finalDto.messageId);
    } catch (error) {
      return this.failSend(sessionId, 'forward', message, finalDto, error);
    }
    // persistSentState preserves the empty-id rule: a forward whose engine couldn't recover the sent
    // copy's id leaves waMessageId NULL so no ack mis-matches it.
    return this.persistSentState(message, result);
  }

  /**
   * Save incoming message (called from session webhook dispatch)
   */
  async saveIncomingMessage(sessionId: string, data: Partial<Message>): Promise<Message> {
    const message = this.messageRepository.create({
      ...data,
      sessionId,
      direction: MessageDirection.INCOMING,
    });
    return this.messageRepository.save(message);
  }

  /**
   * Save outgoing message to database.
   * When called before sending, creates a record with PENDING status; bulk send reuses this after a
   * successful send (status SENT) so batch messages are persisted like single sends.
   */
  async saveOutgoingMessage(
    sessionId: string,
    data: {
      waMessageId?: string;
      chatId: string;
      body?: string;
      type: string;
      timestamp?: number;
      status?: MessageStatus;
      metadata?: Record<string, unknown>;
    },
  ): Promise<Message> {
    const session = await this.sessionService.findOne(sessionId);
    const message = this.messageRepository.create({
      sessionId,
      // An engine that sent a message but could not read its id back reports an empty id (see the
      // whatsapp-web.js adapter's `toMessageResult`). Store NULL rather than '': the
      // (sessionId, waMessageId) unique index is not partial, so a second id-less send in the same
      // session collides on '' while NULLs stay exempt — and in the bulk path that violation is
      // swallowed into a warning, losing the row silently. Normalizing at this one chokepoint covers
      // every caller instead of relying on each to remember.
      waMessageId: data.waMessageId || undefined,
      chatId: data.chatId,
      from: session?.phone || 'me',
      to: data.chatId,
      body: data.body,
      type: data.type,
      direction: MessageDirection.OUTGOING,
      timestamp: data.timestamp,
      status: data.status ?? MessageStatus.PENDING,
      metadata: data.metadata,
    });
    const saved = await this.messageRepository.save(message);
    this.emitPersisted(sessionId, saved);
    return saved;
  }

  // Fire-and-forget: a plugin handler must never break the send path. The built-in FTS search provider
  // is DB-synced and does NOT consume this; it exists for plugin providers (Spec 2) + general use.
  // Emitted for EVERY persisted state of an outbound row — the initial PENDING write AND each later
  // transition (SENT / FAILED / merge) — so a provider's copy never stays stuck at PENDING (#906).
  // The payload is a shallow snapshot: the same entity instance is mutated as the send progresses
  // (PENDING → SENT/FAILED), and fire-and-forget execution must still see the state at emission time.
  private emitPersisted(sessionId: string, message: Message): void {
    void this.hookManager
      .execute('message:persisted', { sessionId, message: { ...message } }, { sessionId, source: 'MessageService' })
      .catch(() => undefined);
  }

  /**
   * Persist a send as FAILED, dropping any outbound media payload first. A failed row's media base64
   * (often multi-MB) is never displayed or retried, so keeping it only bloats the messages table; the
   * mimetype/filename are kept so the row still describes what was attempted.
   */
  private async saveFailedMessage(message: Message): Promise<void> {
    const media = (message.metadata as { media?: { data?: unknown } } | undefined)?.media;
    if (media) {
      delete media.data;
    }
    message.status = MessageStatus.FAILED;
    await this.messageRepository.save(message);
    // Reconcile the earlier PENDING emission (#906): a provider must see the terminal FAILED state.
    this.emitPersisted(message.sessionId, message);
  }

  /**
   * Persist the SENT state AFTER the engine has already accepted the message. The send already
   * succeeded, so a failure to write the SENT row must NOT be surfaced as a send failure — a transient
   * DB fault would otherwise mark a delivered message permanently FAILED and (for text) fire
   * `message:failed`. Log and return success instead.
   */
  private async persistSentState(message: Message, result: MessageResult): Promise<MessageResponseDto> {
    // A send whose engine couldn't read the sent message's id back reports an empty id — a forward that
    // can't recover the copy, or a WhatsApp Web build that renamed the id field out from under the
    // engine. Leave waMessageId unset (NULL) so no ack mis-matches it.
    if (result.id) message.waMessageId = result.id;
    message.status = MessageStatus.SENT;
    message.timestamp = result.timestamp;
    try {
      await this.messageRepository.save(message);
      // Reconcile the earlier PENDING emission with the finalized row (#906).
      this.emitPersisted(message.sessionId, message);
    } catch (persistError) {
      if (result.id && isUniqueConstraintError(persistError)) {
        // The engine's own-send echo (onMessageCreate) won the race and already persisted a row with
        // this waMessageId. That row carries only a media-less marker — merge our SENT state AND our
        // metadata (the actual media payload) onto it BEFORE dropping this redundant PENDING row, or
        // the payload-bearing row is the one that gets deleted and the media is gone after a reload.
        // Best-effort throughout: the send itself already succeeded.
        this.logger.debug(
          `Send echo already persisted ${result.id}; merging state and dropping the redundant pending row`,
          {
            messageId: message.id,
          },
        );
        const patch: QueryDeepPartialEntity<Message> = { status: MessageStatus.SENT, timestamp: result.timestamp };
        if (message.metadata) {
          patch.metadata = message.metadata as QueryDeepPartialEntity<Record<string, unknown>>;
        }
        await this.messageRepository
          .update({ sessionId: message.sessionId, waMessageId: result.id }, patch)
          .catch(err =>
            this.logger.warn(`Merging SENT state onto the echo-persisted row failed (id=${result.id})`, {
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        await this.messageRepository.delete({ id: message.id }).catch(() => undefined);
        // Reconcile provider indexes (#906): upsert the surviving echo row (now carrying our SENT
        // state + media) and drop the ghost PENDING document this redundant row produced earlier.
        const surviving = await this.messageRepository
          .findOne({ where: { sessionId: message.sessionId, waMessageId: result.id } })
          .catch(() => null);
        if (surviving) this.emitPersisted(message.sessionId, surviving);
        void this.hookManager
          .execute(
            'message:deleted',
            { sessionId: message.sessionId, message: { ...message } },
            { sessionId: message.sessionId, source: 'MessageService' },
          )
          .catch(() => undefined);
      } else {
        this.logger.warn(`Persisting SENT state failed after a successful send (id=${result.id})`, {
          error: persistError instanceof Error ? persistError.message : String(persistError),
        });
      }
    }
    return { messageId: result.id, timestamp: result.timestamp };
  }

  // ========== Phase 3: Reactions ==========

  async reactToMessage(sessionId: string, dto: { chatId: string; messageId: string; emoji: string }): Promise<void> {
    const engine = this.getEngine(sessionId);
    await engine.reactToMessage(dto.chatId, dto.messageId, dto.emoji);
  }

  async getMessageReactions(sessionId: string, chatId: string, messageId: string) {
    const engine = this.getEngine(sessionId);
    return engine.getMessageReactions(chatId, messageId);
  }

  /** Maximum messages a single getChatHistory call may request from the engine. */
  private static readonly MAX_CHAT_HISTORY_LIMIT = 100;

  /** Higher ceiling for opt-in deep history (`deep=true`). Bounded so a caller still can't ask unbounded. */
  private static readonly MAX_DEEP_CHAT_HISTORY_LIMIT = 2000;

  /**
   * Fetch chat history live from WhatsApp (bypasses local DB).
   * Returns the most recent `limit` messages for the given chat.
   * When `includeMedia` is true, downloads media (base64) for messages that have it.
   *
   * `limit` is clamped to [1, 100] (and falls back to 50 for non-finite input) so a caller cannot ask the
   * engine to fetch an unbounded number of messages. When `deep` is true the ceiling is raised to 2000
   * (for reaching weeks/months back on whatsapp-web.js, which can load earlier messages on demand) and
   * media is forced off — downloading base64 for up to 2000 messages would be an enormous, slow payload.
   *
   * An optional `signal` (HTTP client disconnect) is threaded to the engine, which checks it between
   * media downloads. Callers without cancellation keep the exact three-argument engine call shape.
   */
  async getChatHistory(
    sessionId: string,
    chatId: string,
    limit = 50,
    includeMedia = false,
    deep = false,
    signal?: AbortSignal,
  ) {
    const engine = this.getEngine(sessionId);
    const ceiling = deep ? MessageService.MAX_DEEP_CHAT_HISTORY_LIMIT : MessageService.MAX_CHAT_HISTORY_LIMIT;
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), ceiling) : 50;
    const media = deep ? false : includeMedia;
    return signal
      ? engine.getChatHistory(chatId, safeLimit, media, undefined, signal)
      : engine.getChatHistory(chatId, safeLimit, media);
  }

  // ========== Delete Message ==========

  async deleteMessage(
    sessionId: string,
    dto: { chatId: string; messageId: string; forEveryone?: boolean },
  ): Promise<void> {
    const engine = this.getEngine(sessionId);
    await engine.deleteMessage(dto.chatId, dto.messageId, dto.forEveryone ?? true);

    // Flag the stored message as revoked. No localized display string is persisted here;
    // the dashboard renders the localized "message deleted" text.
    try {
      await this.messageRepository.update({ sessionId, waMessageId: dto.messageId }, { body: '', type: 'revoked' });
    } catch (err) {
      this.logger.warn(`Failed to flag deleted message ${dto.messageId} as revoked`, { error: String(err) });
    }
  }

  // ========== Edit Message ==========

  async editMessage(
    sessionId: string,
    dto: { chatId: string; messageId: string; body: string },
  ): Promise<MessageResponseDto> {
    const engine = this.getEngine(sessionId);
    // An edit replaces the text the recipient sees, so it is content leaving the account and goes
    // through the same moderation chokepoint as every other sender. A plugin can rewrite `body`
    // here exactly as it can for a first send.
    const finalDto = await this.applySendingGate(sessionId, 'edit', dto);
    const result = await engine.editMessage(finalDto.chatId, finalDto.messageId, finalDto.body);

    // Best-effort: reflect the new body in the stored copy (mirrors deleteMessage's revoked flag),
    // serialized with the inbound edit/reaction writers through the session's per-message mutation
    // queue. A missing row must not fail the request — the engine edit already succeeded.
    await this.messageProjector.recordOutboundMessageEdit(sessionId, finalDto.messageId, finalDto.body);
    return { messageId: result.id, timestamp: result.timestamp };
  }

  /**
   * The number's Meta-approved templates, or null when its engine sends free text only (a WhatsApp Web
   * number needs none). Only on the official Cloud API must a first message be one of these.
   */
  async approvedTemplates(sessionId: string): Promise<Array<ApprovedTemplate> | null> {
    const engine = this.getEngine(sessionId) as {
      listMessageTemplates?: () => Promise<
        Array<{
          name: string;
          language: string;
          status: string;
          category: string;
          components: Array<Record<string, unknown>>;
          parameterFormat?: string;
        }>
      >;
    };
    if (typeof engine.listMessageTemplates !== 'function') return null;
    return (await engine.listMessageTemplates())
      .filter(t => t.status === 'APPROVED')
      .map(t => {
        const named = t.parameterFormat?.toUpperCase() === 'NAMED';
        const format = named ? 'NAMED' : 'POSITIONAL';
        const part = (type: string) => t.components.find(c => String(c.type).toUpperCase() === type);
        const body = (part('BODY')?.text as string | undefined) ?? '';
        const header = part('HEADER');
        // Meta wants positional values in number order, whatever order the text uses them in.
        const vars = templateVariableNames(body, format);
        return {
          name: t.name,
          language: t.language,
          category: t.category,
          body,
          named,
          vars: named ? vars : vars.sort((a, b) => Number(a) - Number(b)),
          headerFormat: header ? (typeof header.format === 'string' ? header.format : 'TEXT').toUpperCase() : 'NONE',
          headerVar: templateVariableNames(typeof header?.text === 'string' ? header.text : '', format)[0] ?? '',
        };
      });
  }

  private getEngine(sessionId: string) {
    return this.engines.require(
      sessionId,
      () => new BadRequestException(`Session '${sessionId}' is not active. Start the session first.`),
    );
  }

  /**
   * Humanising delay: show the engine's typing indicator and pause for a length-scaled, jittered
   * interval before the real send, so automated single sends don't look instantaneous (anti-ban).
   * ON by default — set `SIMULATE_TYPING=false` to disable. Engine-agnostic (goes through
   * `sendChatState`) and strictly best-effort — it never throws and never blocks the send if presence
   * fails or the engine has no presence concept. `SIMULATE_TYPING_MAX_MS` (default 5000) caps the pause.
   * Note: this covers single sends only; bulk sends use their own `delayBetweenMessages` throttle.
   */
  private async simulateTypingIfEnabled(engine: IWhatsAppEngine, chatId: string, text: string): Promise<void> {
    const { simulateTyping, simulateTypingMaxMs } = resolveFeatureFlags(this.configService);
    if (!simulateTyping) return;
    try {
      await engine.sendChatState(chatId, 'typing');
      // Official Cloud API carries no ban risk, so the humanising pause would only slow replies down.
      if (engine instanceof CloudApiAdapter) return;
      const maxMs = simulateTypingMaxMs;
      const planned = Math.min(maxMs, 500 + text.length * 45);
      const jittered = Math.round(planned * (0.85 + Math.random() * 0.3)); // ±15% so it isn't metronomic
      await new Promise(resolve => setTimeout(resolve, jittered));
    } catch (error) {
      this.logger.warn(`simulateTyping skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Map a blocked outbound media fetch (SSRF guard) to an HTTP 400 so a
   * caller-supplied internal/unsafe URL returns a client error instead of a 500.
   * The raw guard message names the resolved internal IP (a recon/DNS-rebind oracle), so return a
   * generic message to the client and keep the detail in the server log only. Others pass through.
   */
  private toClientFacingError(error: unknown): unknown {
    if (error instanceof SsrfBlockedError) {
      this.logger.warn(`Outbound media fetch blocked by SSRF guard: ${error.message}`);
      return new BadRequestException(SSRF_BLOCKED_CLIENT_MESSAGE);
    }
    return error;
  }

  private buildMediaInput(dto: SendMediaMessageDto): MediaInput {
    const base64 = stripBase64DataUri(dto.base64);
    if (!dto.url && !base64) {
      throw new BadRequestException('Either url or base64 must be provided');
    }

    if (base64 && !dto.mimetype) {
      throw new BadRequestException('mimetype is required when using base64 data');
    }

    // Bound an outbound base64 payload to the same byte cap as URL/inbound media, before it is
    // persisted or handed to the engine. URL media is already capped while streaming.
    assertBase64WithinMediaCap(base64);

    return {
      mimetype: dto.mimetype || 'application/octet-stream',
      // base64 wins over url when both are present: it is the explicit local payload, and a stale
      // `url` (e.g. a Swagger/example default left in the body) must not be fetched in its place.
      // Aligns the send selection with the base64-first persisted metadata and the url field's
      // `@ValidateIf((o) => !o.base64)` (which skips @IsUrl when base64 is present) — #670.
      data: base64 || dto.url!,
      filename: dto.filename,
      caption: dto.caption,
      mentions: dto.mentions,
    };
  }
}
