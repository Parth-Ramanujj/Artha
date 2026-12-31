import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, In, Repository } from 'typeorm';
import { restoreSecrets } from './config-secrets';
import { readableBusinessIds } from './owner-scope';
import { Integration, IntegrationType, IntegrationStatus } from './entities/integration.entity';
import { CreateIntegrationDto, UpdateIntegrationDto } from './dto/integration.dto';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { isIP } from 'net';
import { createLogger } from '../../common/services/logger.service';
import {
  assertSafeFetchUrl,
  isSsrfProtectionEnabled,
  redactSsrfError,
  resolveSafeHost,
  SsrfBlockedError,
  SSRF_BLOCKED_CLIENT_MESSAGE,
  withSafeFetch,
} from '../../common/security/ssrf-guard';
import { scalarToString } from '../../common/utils/scalar-string';
import { GoogleWorkspaceService, isGoogleType } from './google/google-workspace.service';

/** The SMTP settings an email integration keeps in its config. */
export interface SmtpConfig {
  host: string;
  port: number;
  secure?: boolean;
  username: string;
  password: string;
  fromAddress: string;
  fromName?: string;
}

/** The ports mail servers listen on for sending. */
const MAIL_PORTS = [25, 465, 587, 2525];
const BREVO_API = 'https://api.brevo.com/v3';
const BREVO_TIMEOUT_MS = 20_000;

/** Email through Brevo's HTTPS API: works where SMTP ports are blocked (Render's free tier). */
export interface BrevoConfig {
  apiKey: string;
  fromAddress: string;
  fromName?: string;
  /** Where people's answers go; Brevo only sends, so replies are not read back. */
  replyTo?: string;
}

export function readBrevoConfig(config: Record<string, unknown> | null | undefined): BrevoConfig {
  const c = config ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const brevo: BrevoConfig = {
    apiKey: str(c.apiKey),
    fromAddress: str(c.fromAddress),
    fromName: str(c.fromName) || undefined,
    replyTo: str(c.replyTo) || undefined,
  };
  const missing = (['apiKey', 'fromAddress'] as const).filter(k => !brevo[k]);
  if (missing.length) throw new BadRequestException(`Email settings missing: ${missing.join(', ')}`);
  return brevo;
}

export function readSmtpConfig(config: Record<string, unknown> | null | undefined): SmtpConfig {
  const c = config ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const port = Number(c.port ?? 587);
  const smtp: SmtpConfig = {
    host: str(c.host),
    port,
    secure: c.secure === true || c.secure === 'true' || port === 465,
    username: str(c.username),
    password: str(c.password),
    fromAddress: str(c.fromAddress),
    fromName: str(c.fromName) || undefined,
  };
  const missing: string[] = (['host', 'username', 'password', 'fromAddress'] as const).filter(k => !smtp[k]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) missing.push('port');
  if (missing.length) throw new BadRequestException(`Email settings missing: ${missing.join(', ')}`);
  return smtp;
}

/** One outgoing email; html and attachments are optional (the text part is always sent). */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
  headers?: Record<string, string>;
}

@Injectable()
export class IntegrationService {
  private readonly logger = createLogger('IntegrationService');

  constructor(
    @InjectRepository(Integration, 'data') private readonly repo: Repository<Integration>,
    @Optional() private readonly google?: GoogleWorkspaceService,
  ) {}

  async findAll(businessId: string, type?: string) {
    const ids = await readableBusinessIds(this.repo.manager, businessId);
    const where: FindOptionsWhere<Integration> = { businessId: In(ids), ...(type ? { type } : {}) };
    return this.repo.find({ where, order: { createdAt: 'DESC' } });
  }

  async findOne(id: string, businessId: string) {
    const ids = await readableBusinessIds(this.repo.manager, businessId);
    const integration = await this.repo.findOne({ where: { id, businessId: In(ids) } });
    if (!integration) throw new NotFoundException('Integration not found');
    return integration;
  }

  private async validateTargetUrl(config?: Record<string, unknown> | null): Promise<void> {
    const raw = config?.webhookUrl || config?.url || config?.apiUrl || config?.endpoint;
    if (!raw || !isSsrfProtectionEnabled()) return;
    try {
      await assertSafeFetchUrl(scalarToString(raw));
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        this.logger.warn(`Integration URL rejected by SSRF guard: ${error.message}`);
        throw new BadRequestException(SSRF_BLOCKED_CLIENT_MESSAGE);
      }
      throw error;
    }
  }

  async create(businessId: string, dto: CreateIntegrationDto) {
    const validTypes = Object.values(IntegrationType);
    if (!validTypes.includes(dto.type as IntegrationType)) {
      throw new BadRequestException(`Invalid integration type. Valid types: ${validTypes.join(', ')}`);
    }
    await this.validateTargetUrl(dto.config);
    const integration = this.repo.create({
      ...dto,
      businessId,
      status: IntegrationStatus.PENDING,
    });
    return this.repo.save(integration);
  }

  async update(id: string, businessId: string, dto: UpdateIntegrationDto) {
    const integration = await this.findOne(id, businessId);
    const saved = integration.config;
    if (dto.config) {
      await this.validateTargetUrl(dto.config);
    }
    Object.assign(integration, dto);
    if (dto.config) integration.config = restoreSecrets(dto.config, saved);
    return this.repo.save(integration);
  }

  async testConnection(id: string, businessId: string) {
    const integration = await this.findOne(id, businessId);
    const saveCheck = async (res: { success: boolean; message: string }) => {
      integration.status = res.success ? IntegrationStatus.CONNECTED : IntegrationStatus.ERROR;
      integration.lastError = res.success ? null : res.message;
      await this.repo.save(integration);
      return res;
    };
    if (integration.type === (IntegrationType.EMAIL_SMTP as string)) {
      try {
        return await saveCheck(await this.verifySmtp(integration.config));
      } catch (err) {
        return saveCheck({ success: false, message: err instanceof Error ? err.message : String(err) });
      }
    }
    if (integration.type === (IntegrationType.EMAIL_BREVO as string)) {
      try {
        return await saveCheck(await this.verifyBrevo(integration.config));
      } catch (err) {
        return saveCheck({ success: false, message: err instanceof Error ? err.message : String(err) });
      }
    }
    if (isGoogleType(integration.type)) {
      if (!this.google) return { success: false, message: 'Google sign-in is not available' };
      return this.google.verify(integration);
    }
    const targetUrl =
      integration.config?.webhookUrl ||
      integration.config?.url ||
      integration.config?.apiUrl ||
      integration.config?.endpoint;

    if (!targetUrl && !integration.config?.apiKey) {
      return {
        success: false,
        message: 'No Webhook URL or API Key configured for this integration',
      };
    }

    if (targetUrl) {
      const startTime = Date.now();

      try {
        const res = await withSafeFetch(
          scalarToString(targetUrl),
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': 'Artha-Integration-Probe/1.0',
              ...(integration.config?.apiKey
                ? { Authorization: `Bearer ${scalarToString(integration.config.apiKey)}` }
                : {}),
            },
            body: JSON.stringify({
              event: 'integration.verify',
              integrationId: integration.id,
              type: integration.type,
              name: integration.name,
              timestamp: new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(6000),
          },
          response => ({ ok: response.ok, status: response.status, statusText: response.statusText }),
          { guard: isSsrfProtectionEnabled(), followRedirects: true },
        );
        const latencyMs = Date.now() - startTime;

        if (res.ok || res.status === 200 || res.status === 201 || res.status === 204) {
          integration.status = IntegrationStatus.CONNECTED;
          integration.lastError = null;
          await this.repo.save(integration);
          return {
            success: true,
            statusCode: res.status,
            latencyMs,
            message: `Connected successfully (${latencyMs}ms)`,
          };
        } else {
          integration.status = IntegrationStatus.ERROR;
          integration.lastError = `Target returned HTTP ${res.status}: ${res.statusText}`;
          await this.repo.save(integration);
          return {
            success: false,
            statusCode: res.status,
            latencyMs,
            message: integration.lastError,
          };
        }
      } catch (err) {
        integration.status = IntegrationStatus.ERROR;
        integration.lastError =
          err instanceof SsrfBlockedError
            ? redactSsrfError(err, this.logger, 'integration test')
            : `Connection failed: ${err instanceof Error ? err.message : String(err)}`;
        await this.repo.save(integration);
        return {
          success: false,
          latencyMs: Date.now() - startTime,
          message: integration.lastError,
        };
      }
    }

    integration.status = IntegrationStatus.CONNECTED;
    integration.lastError = null;
    await this.repo.save(integration);
    return {
      success: true,
      message: 'Credentials saved and integration connected',
    };
  }

  async connect(id: string, businessId: string) {
    const res = await this.testConnection(id, businessId);
    if (!res.success) {
      throw new BadRequestException(res.message);
    }
    const integration = await this.findOne(id, businessId);
    if (!integration.enabled) {
      integration.enabled = true;
      await this.repo.save(integration);
    }
    return integration;
  }

  /** Pause without revoking external OAuth tokens so re-enabling does not require re-auth. */
  async disconnect(id: string, businessId: string) {
    const integration = await this.findOne(id, businessId);
    integration.enabled = false;
    integration.status = IntegrationStatus.DISCONNECTED;
    return this.repo.save(integration);
  }

  async remove(id: string, businessId: string) {
    const integration = await this.findOne(id, businessId);
    if (isGoogleType(integration.type) && this.google) {
      await this.google.revoke(integration);
    }
    await this.repo.remove(integration);
  }

  /** Logs in to the SMTP server with the saved settings; nothing is sent. */
  async verifySmtp(config: Record<string, unknown> | null | undefined) {
    const smtp = readSmtpConfig(config);
    if (!MAIL_PORTS.includes(smtp.port)) {
      return { success: false, message: `SMTP login failed: the port must be one of ${MAIL_PORTS.join(', ')}` };
    }
    let transport: Transporter | undefined;
    try {
      transport = await this.smtpTransport(smtp);
      await transport.verify();
      return { success: true, message: `Connected to ${smtp.host}:${smtp.port} as ${smtp.username}` };
    } catch (err) {
      // The server's own words stay in the log: they would tell the caller what runs on that address.
      this.logger.warn(`SMTP check of ${smtp.host}:${smtp.port} failed: ${(err as Error).message}`);
      const reason =
        (err as { code?: string }).code === 'EAUTH'
          ? 'the mail server refused this username or password'
          : 'no working mail server at this host and port';
      return { success: false, message: `SMTP login failed: ${reason}` };
    } finally {
      transport?.close();
    }
  }

  /** Checks the Brevo key with a read-only account call; nothing is sent. */
  async verifyBrevo(config: Record<string, unknown> | null | undefined) {
    const brevo = readBrevoConfig(config);
    try {
      const res = await fetch(`${BREVO_API}/account`, {
        headers: { 'api-key': brevo.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
      });
      return res.ok
        ? { success: true, message: 'Brevo key works' }
        : { success: false, message: `Brevo refused the key (HTTP ${res.status})` };
    } catch (err) {
      return { success: false, message: `Brevo is not reachable: ${(err as Error).message}` };
    }
  }

  /** Sends one email through the integration's SMTP account or Brevo key. */
  async sendEmail(id: string, businessId: string, msg: EmailMessage) {
    const integration = await this.findOne(id, businessId);
    if (integration.enabled === false) {
      throw new BadRequestException('This email integration is paused');
    }
    if (integration.type === (IntegrationType.EMAIL_BREVO as string)) {
      return this.sendBrevo(readBrevoConfig(integration.config), msg);
    }
    if (integration.type !== (IntegrationType.EMAIL_SMTP as string)) {
      throw new BadRequestException('This integration is not an email integration');
    }
    const smtp = readSmtpConfig(integration.config);
    const transport = await this.smtpTransport(smtp);
    try {
      const info = await transport.sendMail({
        from: smtp.fromName ? `"${smtp.fromName.replace(/"/g, '')}" <${smtp.fromAddress}>` : smtp.fromAddress,
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        ...(msg.html ? { html: msg.html } : {}),
        ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
        ...(msg.headers ? { headers: msg.headers } : {}),
      });
      return { success: true, messageId: info.messageId };
    } finally {
      transport.close();
    }
  }

  private async sendBrevo(brevo: BrevoConfig, msg: EmailMessage) {
    const res = await fetch(`${BREVO_API}/smtp/email`, {
      method: 'POST',
      headers: { 'api-key': brevo.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: brevo.fromAddress, ...(brevo.fromName ? { name: brevo.fromName } : {}) },
        to: [{ email: msg.to }],
        ...(brevo.replyTo ? { replyTo: { email: brevo.replyTo } } : {}),
        subject: msg.subject,
        textContent: msg.text,
        ...(msg.html ? { htmlContent: msg.html } : {}),
        ...(msg.attachments?.length
          ? { attachment: msg.attachments.map(a => ({ name: a.filename, content: a.content.toString('base64') })) }
          : {}),
        ...(msg.headers ? { headers: msg.headers } : {}),
      }),
      signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as { messageId?: string; message?: string };
    if (!res.ok) throw new BadRequestException(`Brevo did not send: ${body.message ?? `HTTP ${res.status}`}`);
    return { success: true, messageId: body.messageId ?? '' };
  }

  /** Customers type the host, so it must be a public address, and the connection goes to the address checked. */
  private async smtpTransport(smtp: SmtpConfig): Promise<Transporter> {
    const vetted = isSsrfProtectionEnabled()
      ? await resolveSafeHost(smtp.host).catch(err => {
          throw new BadRequestException(redactSsrfError(err, this.logger, 'a mail server'));
        })
      : null;
    return nodemailer.createTransport({
      host: (vetted?.find(a => a.family === 4) ?? vetted?.[0])?.address ?? smtp.host,
      tls: { servername: isIP(smtp.host) ? undefined : smtp.host },
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.username, pass: smtp.password },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });
  }

  getAvailableTypes() {
    return [
      {
        type: IntegrationType.EMAIL_SMTP,
        label: 'Email (SMTP)',
        category: 'email',
        description: 'Send emails from your own mailbox through any SMTP server',
      },
      {
        type: IntegrationType.EMAIL_BREVO,
        label: 'Email (Brevo API)',
        category: 'email',
        description: "Send emails through Brevo's HTTPS API, for hosts that block SMTP",
      },
      {
        type: IntegrationType.GOOGLE_GMAIL,
        label: 'Gmail',
        category: 'google',
        description: 'Send emails from your own Google account',
      },
      {
        type: IntegrationType.GOOGLE_CALENDAR,
        label: 'Google Calendar (sign-in)',
        category: 'google',
        description: 'Read and create events in your Google Calendar',
      },
      {
        type: IntegrationType.GOOGLE_SHEETS,
        label: 'Google Sheets',
        category: 'google',
        description: 'Add rows to spreadsheets you choose',
      },
      {
        type: IntegrationType.GOOGLE_DRIVE,
        label: 'Google Drive',
        category: 'google',
        description: 'Files this app creates in your Google Drive',
      },
      {
        type: IntegrationType.GOOGLE_BUSINESS,
        label: 'Google Business Profile',
        category: 'google',
        description: 'Read reviews, reply to them and publish posts',
      },
      {
        type: IntegrationType.GOOGLE_YOUTUBE,
        label: 'YouTube',
        category: 'google',
        description: 'Read comments on your channel and reply to them automatically',
      },
    ];
  }
}
