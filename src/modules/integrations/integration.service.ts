import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, In, Repository } from 'typeorm';
import { readableBusinessIds } from './owner-scope';
import { Integration, IntegrationType, IntegrationStatus } from './entities/integration.entity';
import { CreateIntegrationDto, UpdateIntegrationDto } from './dto/integration.dto';
import * as nodemailer from 'nodemailer';
import { scalarToString } from '../../common/utils/scalar-string';
import { GoogleWorkspaceService, isGoogleType } from './google/google-workspace.service';

const RELAY_TIMEOUT_MS = 45_000;

type RelayAnswer = { success: boolean; message?: string; messageId?: string };

/**
 * Hosts like Render's free tier block outgoing SMTP ports. With SMTP_RELAY_URL and SMTP_RELAY_TOKEN set, SMTP
 * logins and sends go over HTTPS to a relay that may reach mail servers (PadosiAgent's /artha/mail-relay/).
 */
function smtpRelay(): { url: string; token: string } | null {
  const url = process.env.SMTP_RELAY_URL?.trim();
  const token = process.env.SMTP_RELAY_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

async function callRelay(relay: { url: string; token: string }, body: Record<string, unknown>): Promise<RelayAnswer> {
  try {
    const res = await fetch(relay.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-relay-token': relay.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    const answer = (await res.json().catch(() => null)) as RelayAnswer | null;
    if (!answer || typeof answer.success !== 'boolean') {
      return { success: false, message: `Mail relay answered HTTP ${res.status} without a result` };
    }
    return answer;
  } catch (err) {
    return { success: false, message: `Mail relay is not reachable: ${(err as Error).message}` };
  }
}

/** Only what the relay needs to log in and send. */
const relaySmtp = (smtp: SmtpConfig) => ({
  host: smtp.host,
  port: smtp.port,
  username: smtp.username,
  password: smtp.password,
  fromAddress: smtp.fromAddress,
  fromName: smtp.fromName ?? '',
});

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

@Injectable()
export class IntegrationService {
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

  async create(businessId: string, dto: CreateIntegrationDto) {
    const validTypes = Object.values(IntegrationType);
    if (!validTypes.includes(dto.type as IntegrationType)) {
      throw new BadRequestException(`Invalid integration type. Valid types: ${validTypes.join(', ')}`);
    }
    const integration = this.repo.create({
      ...dto,
      businessId,
      status: IntegrationStatus.PENDING,
    });
    return this.repo.save(integration);
  }

  async update(id: string, businessId: string, dto: UpdateIntegrationDto) {
    const integration = await this.findOne(id, businessId);
    Object.assign(integration, dto);
    return this.repo.save(integration);
  }

  async testConnection(id: string, businessId: string) {
    const integration = await this.findOne(id, businessId);
    if (integration.type === (IntegrationType.EMAIL_SMTP as string)) {
      return this.verifySmtp(integration.config);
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
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);

      try {
        const res = await fetch(scalarToString(targetUrl), {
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
          signal: controller.signal,
        });
        clearTimeout(timeout);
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
        clearTimeout(timeout);
        integration.status = IntegrationStatus.ERROR;
        integration.lastError = `Connection failed: ${err instanceof Error ? err.message : String(err)}`;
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
    if (!res.success && res.message.includes('HTTP')) {
      throw new BadRequestException(res.message);
    }
    return this.findOne(id, businessId);
  }

  async disconnect(id: string, businessId: string) {
    const integration = await this.findOne(id, businessId);
    if (isGoogleType(integration.type) && this.google) {
      await this.google.revoke(integration);
    }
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
    const relay = smtpRelay();
    if (relay) {
      const check = await callRelay(relay, { smtp: relaySmtp(smtp), verifyOnly: true });
      return { success: check.success, message: check.message ?? `Mail relay checked ${smtp.host}` };
    }
    const transport = this.smtpTransport(smtp);
    try {
      await transport.verify();
      return { success: true, message: `Connected to ${smtp.host}:${smtp.port} as ${smtp.username}` };
    } catch (err) {
      return { success: false, message: `SMTP login failed: ${(err as Error).message}` };
    } finally {
      transport.close();
    }
  }

  /** Sends one email through the integration's SMTP account. */
  async sendEmail(id: string, businessId: string, msg: { to: string; subject: string; text: string }) {
    const integration = await this.findOne(id, businessId);
    if (integration.type !== (IntegrationType.EMAIL_SMTP as string)) {
      throw new BadRequestException('This integration is not an email integration');
    }
    const smtp = readSmtpConfig(integration.config);
    const relay = smtpRelay();
    if (relay) {
      const sent = await callRelay(relay, { smtp: relaySmtp(smtp), to: msg.to, subject: msg.subject, text: msg.text });
      if (!sent.success) throw new BadRequestException(sent.message ?? 'Mail relay did not send');
      return { success: true, messageId: sent.messageId ?? '' };
    }
    const transport = this.smtpTransport(smtp);
    try {
      const info = await transport.sendMail({
        from: smtp.fromName ? `"${smtp.fromName.replace(/"/g, '')}" <${smtp.fromAddress}>` : smtp.fromAddress,
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
      });
      return { success: true, messageId: info.messageId };
    } finally {
      transport.close();
    }
  }

  private smtpTransport(smtp: SmtpConfig) {
    return nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.username, pass: smtp.password },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
    });
  }

  getAvailableTypes() {
    return [
      {
        type: IntegrationType.CRM_ZOHO,
        label: 'Zoho CRM',
        category: 'crm',
        description: 'Sync contacts and deals with Zoho CRM',
      },
      {
        type: IntegrationType.CRM_HUBSPOT,
        label: 'HubSpot',
        category: 'crm',
        description: 'Sync contacts and deals with HubSpot',
      },
      {
        type: IntegrationType.CRM_SALESFORCE,
        label: 'Salesforce',
        category: 'crm',
        description: 'Sync contacts and leads with Salesforce',
      },
      {
        type: IntegrationType.ECOM_SHOPIFY,
        label: 'Shopify',
        category: 'ecommerce',
        description: 'Sync orders and customers with Shopify',
      },
      {
        type: IntegrationType.ECOM_WOOCOMMERCE,
        label: 'WooCommerce',
        category: 'ecommerce',
        description: 'Sync orders and customers with WooCommerce',
      },
      {
        type: IntegrationType.CALENDAR_GOOGLE,
        label: 'Google Calendar',
        category: 'calendar',
        description: 'Book appointments via Google Calendar',
      },
      {
        type: IntegrationType.EMAIL_SMTP,
        label: 'Email (SMTP)',
        category: 'email',
        description: 'Send emails from your own mailbox through any SMTP server',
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
