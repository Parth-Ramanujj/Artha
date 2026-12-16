import { randomUUID } from 'crypto';
import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EngineRegistry } from '../../engine/engine-registry.service';
import type { IncomingMessage, IWhatsAppEngine } from '../../engine/interfaces/whatsapp-engine.interface';
import { HookManager } from '../../core/hooks';
import { createLogger } from '../../common/services/logger.service';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { Session } from '../session/entities/session.entity';
import { BusinessService } from '../business/business.service';
import { MessageService } from '../message/message.service';
import { WhatsAppForm } from './entities/whatsapp-form.entity';
import { WhatsAppFormSubmission } from './entities/whatsapp-form-submission.entity';
import {
  FlowCategory,
  FormDefinition,
  buildFlowJson,
  buildFlowMessage,
  formIdFromToken,
  isFormDefinition,
  makeFlowToken,
  validateFormDefinition,
} from './flow-definition';

export interface FlowValidationError {
  error?: string;
  message?: string;
  line_start?: number;
}

/** The Cloud API calls a form needs. Other engines don't have them, so they get a clear error. */
type FlowEngine = IWhatsAppEngine & {
  createFlow?: (name: string, categories: string[]) => Promise<string>;
  uploadFlowJson?: (flowId: string, flowJson: Record<string, unknown>) => Promise<FlowValidationError[]>;
  publishFlow?: (flowId: string) => Promise<void>;
  sendInteractiveMessage?: (chatId: string, interactive: Record<string, unknown>) => Promise<{ id: string }>;
};

export interface PublishResult {
  published: boolean;
  metaFlowId: string | null;
  /** Meta's validation messages when the flow was rejected. Empty when published. */
  errors: string[];
}

export interface SentForm {
  messageId: string;
  /** Identifies this one send; the customer's submission carries it back. */
  flowToken: string;
  formName: string;
}

// shortcut: newest 5000 submissions only (also RESPONSE_LIMIT in the dashboard), add paging when a form collects more.
const SUBMISSION_LIST_LIMIT = 5000;

const LIST_BATCH = 10;

@Injectable()
export class WhatsAppFormService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('WhatsAppFormService');
  private readonly hookIds: string[] = [];

  constructor(
    @InjectRepository(WhatsAppForm, 'data') private readonly forms: Repository<WhatsAppForm>,
    @InjectRepository(WhatsAppFormSubmission, 'data')
    private readonly submissions: Repository<WhatsAppFormSubmission>,
    @InjectRepository(Session, 'data') private readonly sessions: Repository<Session>,
    private readonly engines: EngineRegistry,
    private readonly businessService: BusinessService,
    private readonly hookManager: HookManager,
    private readonly messages: MessageService,
  ) {}

  onModuleInit(): void {
    this.hookIds.push(
      this.hookManager.register(
        'whatsapp-form-submissions',
        'message:received',
        hookCtx => {
          const msg = hookCtx.data as IncomingMessage;
          if (hookCtx.sessionId && msg?.flowReply) {
            void this.recordSubmission(hookCtx.sessionId, msg).catch(err =>
              this.logger.error('Could not record form submission', err instanceof Error ? err.message : String(err)),
            );
          }
          return Promise.resolve({ continue: true });
        },
        905,
      ),
    );
  }

  onModuleDestroy(): void {
    for (const id of this.hookIds) this.hookManager.unregister(id);
  }

  /** Without the pictures inside the forms: each can be 500 KB, so only a few forms are read at a time. */
  async list(businessId: string): Promise<WhatsAppForm[]> {
    const order = { updatedAt: 'DESC' } as const;
    const ids = (await this.forms.find({ where: { businessId }, order, select: { id: true } })).map(f => f.id);
    const out: WhatsAppForm[] = [];
    for (let i = 0; i < ids.length; i += LIST_BATCH) {
      const batch = await this.forms.find({ where: { id: In(ids.slice(i, i + LIST_BATCH)), businessId }, order });
      for (const form of batch) {
        if (isFormDefinition(form.definition)) {
          for (const c of form.definition.screens.flatMap(s => s.components)) if ('src' in c) delete c.src;
        }
        out.push(form);
      }
    }
    return out;
  }

  async get(businessId: string, id: string): Promise<WhatsAppForm> {
    const form = await this.forms.findOne({ where: { id, businessId } });
    if (!form) throw new NotFoundException(`WhatsApp form '${id}' not found`);
    return form;
  }

  async create(
    businessId: string,
    input: { name: string; category?: FlowCategory; definition: Record<string, unknown> },
  ): Promise<WhatsAppForm> {
    const definition = this.checkedDefinition(input.definition);
    return this.forms.save(
      this.forms.create({
        businessId,
        name: input.name,
        category: input.category ?? 'OTHER',
        status: 'draft',
        definition,
        metaFlowId: null,
        publishedAt: null,
      }),
    );
  }

  private checkedDefinition(definition: Record<string, unknown>): FormDefinition {
    if (isFormDefinition(definition)) return definition;
    throw new BadRequestException('definition needs a "screens" list, and each screen needs a "components" list');
  }

  /** Editing a published form turns it back into a draft: customers keep the live version until it is republished. */
  async update(
    businessId: string,
    id: string,
    input: { name?: string; category?: FlowCategory; definition?: Record<string, unknown> },
  ): Promise<WhatsAppForm> {
    const form = await this.get(businessId, id);
    if (input.name !== undefined) form.name = input.name;
    if (input.category !== undefined) form.category = input.category;
    if (input.definition !== undefined) {
      form.definition = this.checkedDefinition(input.definition);
      form.status = 'draft';
    }
    return this.forms.save(form);
  }

  async delete(businessId: string, id: string): Promise<void> {
    const form = await this.get(businessId, id);
    // Nothing can list the answers once the form is gone, so customers' personal data must not stay behind.
    await this.forms.manager.transaction(async em => {
      await em.delete(WhatsAppFormSubmission, { businessId, formId: id });
      await em.remove(form);
    });
  }

  /**
   * Uploads the form to Meta and publishes it. A form that was never published reuses its Meta
   * draft; a form published before gets a new Meta flow, because Meta won't change a live one.
   */
  async publish(businessId: string, id: string, sessionId: string): Promise<PublishResult> {
    const form = await this.get(businessId, id);
    const issues = validateFormDefinition(form.definition);
    if (issues.length) throw new BadRequestException(issues);

    const engine = await this.flowEngine(businessId, sessionId);
    if (!engine.createFlow || !engine.uploadFlowJson || !engine.publishFlow) {
      throw new BadRequestException('WhatsApp Forms can only be published from a Cloud API number');
    }

    const reuse = form.metaFlowId && !form.publishedAt;
    // Meta allows each flow name once per account; customers never see this name.
    const flowName = `${form.name.slice(0, 180)} ${randomUUID().slice(0, 8)}`;
    const metaFlowId = reuse
      ? form.metaFlowId!
      : await this.fromMeta('create the form', () => engine.createFlow!(flowName, [form.category]));
    form.metaFlowId = metaFlowId;
    // Saved now so a retry reuses this draft. A form that is already live keeps its live id until the new one is.
    if (!form.publishedAt) await this.forms.save(form);

    const errors = await this.fromMeta('check the form', () =>
      engine.uploadFlowJson!(metaFlowId, buildFlowJson(form.definition, form.id)),
    );
    if (errors.length) {
      const messages = errors.map(e => e.message ?? e.error ?? 'Unknown error');
      this.logger.warn('Meta rejected WhatsApp form', { formId: id, metaFlowId, errors: messages });
      return { published: false, metaFlowId, errors: messages };
    }

    await this.fromMeta('publish the form', () => engine.publishFlow!(metaFlowId));
    form.status = 'published';
    form.publishedAt = new Date();
    await this.forms.save(form);
    this.logger.log('WhatsApp form published', { formId: id, metaFlowId });
    return { published: true, metaFlowId, errors: [] };
  }

  /** Sends a published form to a phone number. Customers can only be messaged inside the 24-hour window or with an approved template. */
  async send(
    businessId: string,
    id: string,
    input: { sessionId: string; phone: string; bodyText?: string },
  ): Promise<{ messageId: string }> {
    const digits = input.phone.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) {
      throw new BadRequestException('Enter the phone number with country code');
    }
    const sent = await this.deliver(businessId, id, input.sessionId, `${digits}@c.us`, input.bodyText);
    return { messageId: sent.messageId };
  }

  /** Sends a published form into the chat a workflow is running in. */
  sendForWorkflow(input: {
    businessId: string;
    formId: string;
    sessionId: string;
    chatId: string;
    bodyText?: string;
  }): Promise<SentForm> {
    return this.deliver(input.businessId, input.formId, input.sessionId, input.chatId, input.bodyText);
  }

  async listSubmissions(businessId: string, formId: string): Promise<WhatsAppFormSubmission[]> {
    await this.get(businessId, formId);
    return this.submissions.find({
      where: { businessId, formId },
      order: { createdAt: 'DESC' },
      take: SUBMISSION_LIST_LIMIT,
    });
  }

  /**
   * Stores a customer's answers. Ignores a token from another app and a submission that arrived on a
   * number of a different business (neither id is a secret, so they alone must not pick the form).
   */
  async recordSubmission(sessionId: string, msg: IncomingMessage): Promise<WhatsAppFormSubmission | null> {
    const reply = msg.flowReply;
    if (!reply || msg.fromMe) return null;
    const formId = formIdFromToken(reply.formId ?? reply.flowToken);
    if (!formId) {
      this.logger.warn('Form answers not stored: they name no form of ours', { sessionId, messageId: msg.id });
      return null;
    }

    const form = await this.forms.findOne({ where: { id: formId } });
    if (!form) return null;
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    const businessId = session?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
    if (businessId !== form.businessId) return null;

    try {
      return await this.submissions.save(
        this.submissions.create({
          businessId,
          formId,
          sessionId,
          chatId: msg.chatId,
          messageId: msg.id,
          flowToken: reply.flowToken,
          answers: reply.answers,
        }),
      );
    } catch (err) {
      // Meta redelivered a webhook we already stored.
      if (isUniqueConstraintError(err)) return null;
      throw err;
    }
  }

  private async deliver(
    businessId: string,
    formId: string,
    sessionId: string,
    chatId: string,
    bodyText?: string,
  ): Promise<SentForm> {
    const form = await this.get(businessId, formId);
    // A draft with a publish date is an edited live form: customers get the live version until it is republished.
    if (!form.publishedAt || !form.metaFlowId) {
      throw new BadRequestException('Publish the form before sending it');
    }
    const engine = await this.flowEngine(businessId, sessionId);
    if (!engine.sendInteractiveMessage) {
      throw new BadRequestException('WhatsApp Forms can only be sent from a Cloud API number');
    }

    const flowToken = makeFlowToken(form.id, randomUUID());
    const message = buildFlowMessage({
      flowId: form.metaFlowId,
      flowToken,
      bodyText: bodyText?.trim() || `Please fill in: ${form.name}`,
      ctaText: 'Open form',
    });
    // The normal send path, so the form shows in the chat history.
    const sent = await this.messages.sendInteractive(sessionId, { chatId, interactive: message });
    return { messageId: sent.messageId, flowToken, formName: form.name };
  }

  /** The live engine of a session that belongs to this business. */
  /** Meta's own reason (duplicate name, missing WABA id, token permission) as a 400, not a bare 500. */
  private async fromMeta<T>(what: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Meta refused to ${what}`, { reason });
      throw new BadRequestException(`Meta could not ${what}: ${reason}`);
    }
  }

  private async flowEngine(businessId: string, sessionId: string): Promise<FlowEngine> {
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session) throw new BadRequestException('WhatsApp number not found');
    const defaultBusiness = await this.businessService.getOrCreateDefaultBusiness();
    if ((session.businessId ?? defaultBusiness.id) !== businessId) {
      throw new BadRequestException('That WhatsApp number does not belong to this business');
    }
    const engine = this.engines.get(sessionId);
    if (!engine) throw new BadRequestException('This WhatsApp number is not connected');
    return engine;
  }
}
