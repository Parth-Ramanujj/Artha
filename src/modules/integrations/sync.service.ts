import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, In, MoreThan, Repository } from 'typeorm';
import { SyncConfig, SyncProvider, SyncStatus } from './entities/sync-config.entity';
import { CreateSyncConfigDto, UpdateSyncConfigDto } from './dto/sync-config.dto';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { csvCell, plainCell } from '../../common/utils/csv';
import { scalarToString } from '../../common/utils/scalar-string';
import { phoneOfChat } from '../workflow/inbound-message-filter';
import { readableBusinessIds } from './owner-scope';
import { restoreSecrets } from './config-secrets';
import {
  assertSafeFetchUrl,
  isSsrfProtectionEnabled,
  redactSsrfError,
  SsrfBlockedError,
  SSRF_BLOCKED_CLIENT_MESSAGE,
  withSafeFetch,
} from '../../common/security/ssrf-guard';

/** What a sync can send today; leads, deals and tickets are not built yet. */
const SYNC_DATA_TYPES = ['contacts', 'conversations'];
const SYNC_BATCH_SIZE = 500;

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    @InjectRepository(SyncConfig, 'data') private readonly repo: Repository<SyncConfig>,
    @InjectRepository(Contact, 'data') private readonly contactRepo: Repository<Contact>,
    @InjectRepository(Conversation, 'data') private readonly convRepo: Repository<Conversation>,
  ) {}

  async findAll(businessId: string, provider?: string) {
    const ids = await readableBusinessIds(this.repo.manager, businessId);
    const where: FindOptionsWhere<SyncConfig> = { businessId: In(ids), ...(provider ? { provider } : {}) };
    return this.repo.find({ where, order: { createdAt: 'DESC' } });
  }

  async findOne(id: string, businessId: string) {
    const ids = await readableBusinessIds(this.repo.manager, businessId);
    const config = await this.repo.findOne({ where: { id, businessId: In(ids) } });
    if (!config) throw new NotFoundException('Sync config not found');
    return config;
  }

  private assertSupported({ provider, dataType }: { provider?: string; dataType?: string }) {
    const validProviders = Object.values(SyncProvider);
    if (provider !== undefined && !validProviders.includes(provider as SyncProvider)) {
      throw new BadRequestException(`Invalid provider. Valid: ${validProviders.join(', ')}`);
    }
    if (dataType !== undefined && !SYNC_DATA_TYPES.includes(dataType)) {
      throw new BadRequestException(
        `Syncing "${dataType}" is not available. Edit the sync and choose a dataType of: ${SYNC_DATA_TYPES.join(', ')}`,
      );
    }
  }

  private async validateTargetUrl(config?: Record<string, unknown> | null): Promise<void> {
    const raw = config?.webhookUrl || config?.url || config?.sheetUrl || config?.endpoint;
    if (!raw || !isSsrfProtectionEnabled()) return;
    try {
      await assertSafeFetchUrl(scalarToString(raw));
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        this.logger.warn(`Sync URL rejected by SSRF guard: ${error.message}`);
        throw new BadRequestException(SSRF_BLOCKED_CLIENT_MESSAGE);
      }
      throw error;
    }
  }

  async create(businessId: string, dto: CreateSyncConfigDto) {
    this.assertSupported(dto);
    await this.validateTargetUrl(dto.config);
    const effectiveBusinessId = businessId || 'default';
    const config = this.repo.create({
      ...dto,
      businessId: effectiveBusinessId,
      status: SyncStatus.ACTIVE,
      syncedCount: 0,
      errorCount: 0,
    });
    return this.repo.save(config);
  }

  async update(id: string, businessId: string, dto: UpdateSyncConfigDto) {
    const config = await this.findOne(id, businessId);
    this.assertSupported(dto);
    const saved = config.config;
    if (dto.config) {
      await this.validateTargetUrl(dto.config);
    }
    Object.assign(config, dto);
    if (dto.config) config.config = restoreSecrets(dto.config, saved);
    await this.repo.save(config);
    return this.findOne(id, businessId);
  }

  private sanitizeRecord(provider: string, record: Record<string, unknown>): Record<string, unknown> {
    if (provider !== (SyncProvider.GOOGLE_SHEETS as string)) return record;
    return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, typeof v === 'string' ? plainCell(v) : v]));
  }

  private mapConversationRecord(c: Conversation, provider: string, syncedAt?: string): Record<string, unknown> {
    const row: Record<string, unknown> = {
      chatId: c.chatId,
      customerName: c.chatName || c.chatId.replace(/@.*$/, ''),
      status: c.status,
      assignedAgent: c.assignedName || c.assignedTo || 'Unassigned',
      lastMessage: c.lastMessagePreview || '',
      unreadCount: c.unreadCount,
      lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : '',
      ...(syncedAt ? { syncedAt } : {}),
    };
    return this.sanitizeRecord(provider, row);
  }

  private mapContactRecord(c: Contact, provider: string, syncedAt?: string): Record<string, unknown> {
    const row: Record<string, unknown> = {
      name: c.name || 'Customer',
      phone: c.phone || phoneOfChat(c.waContactId),
      email: c.email || '',
      notes: c.notes || '',
      tags: c.tags ? c.tags.join(', ') : '',
      city: c.metadata?.city || c.metadata?.location || '',
      ...(syncedAt ? { syncedAt } : { createdAt: c.createdAt ? c.createdAt.toISOString() : '' }),
    };
    return this.sanitizeRecord(provider, row);
  }

  private async ensureContactsFromConversations(readable: string[], effectiveBusinessId: string): Promise<void> {
    const totalConvs = await this.convRepo.count({ where: { businessId: In(readable) } });
    if (totalConvs === 0) return;
    const seen = new Set<string>();
    for (let skip = 0; skip < totalConvs; skip += SYNC_BATCH_SIZE) {
      const convs = await this.convRepo.find({
        where: { businessId: In(readable) },
        order: { updatedAt: 'DESC', id: 'ASC' },
        take: SYNC_BATCH_SIZE,
        skip,
      });
      if (convs.length === 0) break;
      for (const c of convs) {
        if (!c.chatId || seen.has(c.chatId)) continue;
        seen.add(c.chatId);
        const rawPhone = phoneOfChat(c.chatId);
        const item = this.contactRepo.create({
          businessId: effectiveBusinessId,
          waContactId: c.chatId,
          phone: rawPhone || null,
          name: c.chatName || (rawPhone ? `WhatsApp (+${rawPhone})` : 'Customer'),
          notes: 'WhatsApp Conversation Lead',
          tags: ['whatsapp', 'inbound'],
          metadata: {
            source: 'whatsapp_sync',
            sessionId: c.sessionId,
            lastMessagePreview: c.lastMessagePreview,
          },
        });
        try {
          await this.contactRepo.save(item);
        } catch {
          // ignore unique constraint
        }
      }
    }
  }

  async triggerSync(id: string, businessId: string) {
    const config = await this.findOne(id, businessId);
    if (!config.enabled) throw new BadRequestException('Sync is disabled');
    this.assertSupported(config);
    const effectiveBusinessId = businessId || 'default';
    const readable = await readableBusinessIds(this.repo.manager, businessId);
    const syncStartedAt = new Date();
    const syncedAtIso = syncStartedAt.toISOString();

    const targetUrl =
      config.config?.webhookUrl || config.config?.url || config.config?.sheetUrl || config.config?.endpoint;

    if (!targetUrl) {
      return {
        success: false,
        configId: config.id,
        provider: config.provider,
        name: config.name,
        dataType: config.dataType,
        recordsSynced: 0,
        lastSyncAt: config.lastSyncAt,
        status: config.status,
        destination: 'No destination address is set, so nothing was sent',
        sampleRecords: [],
      };
    }

    await this.validateTargetUrl(config.config);

    if (config.dataType !== 'conversations' && !config.lastSyncAt) {
      const totalContacts = await this.contactRepo.count({ where: { businessId: In(readable) } });
      if (totalContacts === 0) {
        await this.ensureContactsFromConversations(readable, effectiveBusinessId);
      }
    }

    const since = config.lastSyncAt ?? null;
    const whereBase = {
      businessId: In(readable),
      ...(since ? { updatedAt: MoreThan(since) } : {}),
    };
    const totalToSync =
      config.dataType === 'conversations'
        ? await this.convRepo.count({ where: whereBase })
        : await this.contactRepo.count({ where: whereBase });

    let sent = 0;
    const sampleRecords: Array<Record<string, unknown>> = [];
    try {
      for (let skip = 0; ; skip += SYNC_BATCH_SIZE) {
        let batch: Array<Record<string, unknown>>;
        if (config.dataType === 'conversations') {
          const convs = await this.convRepo.find({
            where: whereBase,
            order: { updatedAt: 'ASC', id: 'ASC' },
            take: SYNC_BATCH_SIZE,
            skip,
          });
          batch = convs.map(c => this.mapConversationRecord(c, config.provider, syncedAtIso));
        } else {
          const contacts = await this.contactRepo.find({
            where: whereBase,
            order: { createdAt: 'ASC', id: 'ASC' },
            take: SYNC_BATCH_SIZE,
            skip,
          });
          batch = contacts.map(c => this.mapContactRecord(c, config.provider, syncedAtIso));
        }
        if (batch.length === 0) break;
        if (sampleRecords.length < 3) {
          sampleRecords.push(...batch.slice(0, 3 - sampleRecords.length));
        }
        await this.sendBatch(scalarToString(targetUrl), config, batch);
        sent += batch.length;
        if (batch.length < SYNC_BATCH_SIZE) break;
      }
    } catch (err) {
      config.lastError = `Dispatch failed: ${err instanceof Error ? err.message : String(err)}`;
      if (sent > 0) config.lastError += ` (${sent} of ${totalToSync} records were sent)`;
      config.errorCount = (config.errorCount || 0) + 1;
      config.syncedCount = (config.syncedCount || 0) + sent;
      config.status = SyncStatus.ERROR;
      await this.repo.save(config);
      throw new BadRequestException(config.lastError);
    }

    config.lastError = null;
    config.status = SyncStatus.ACTIVE;
    config.lastSyncAt = syncStartedAt;
    config.syncedCount = (config.syncedCount || 0) + sent;
    await this.repo.save(config);

    this.logger.log(
      `Sync executed for ${config.provider} - ${config.name} (${sent} ${config.dataType} records synced)`,
    );

    return {
      success: true,
      configId: config.id,
      provider: config.provider,
      name: config.name,
      dataType: config.dataType,
      recordsSynced: sent,
      lastSyncAt: config.lastSyncAt,
      status: config.status,
      destination: scalarToString(targetUrl),
      sampleRecords,
    };
  }

  private async sendBatch(targetUrl: string, config: SyncConfig, records: Array<Record<string, unknown>>) {
    const apiKey = config.config?.apiKey ? scalarToString(config.config.apiKey).trim() : '';
    try {
      const response = await withSafeFetch(
        targetUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Artha-SyncEngine/1.0',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            event: 'sync.batch',
            provider: config.provider,
            syncConfigId: config.id,
            name: config.name,
            dataType: config.dataType,
            direction: config.direction,
            count: records.length,
            records,
            timestamp: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(10000),
        },
        async res => ({
          ok: res.ok,
          status: res.status,
          statusText: res.statusText,
          body: typeof res.text === 'function' ? await res.text().catch(() => '') : '',
        }),
        { guard: isSsrfProtectionEnabled(), followRedirects: true },
      );
      if (!response.ok) {
        throw new Error(`Target endpoint returned HTTP ${response.status}: ${response.statusText}`);
      }
      if (response.body) {
        let parsed: Record<string, unknown> | null = null;
        try {
          const json = JSON.parse(response.body) as unknown;
          if (json && typeof json === 'object' && !Array.isArray(json)) parsed = json as Record<string, unknown>;
        } catch {
          // Plain-text "OK" responses (e.g. simple Apps Script) are valid.
        }
        if (
          parsed &&
          (scalarToString(parsed.status).toLowerCase() === 'error' || parsed.ok === false || parsed.success === false)
        ) {
          throw new Error(scalarToString(parsed.message ?? parsed.error, 'Target script reported an error'));
        }
      }
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new Error(redactSsrfError(err, this.logger, 'sync batch'), { cause: err });
      }
      throw err;
    }
  }

  async exportData(id: string, businessId: string, format: 'json' | 'csv' = 'json', opts: { limit?: number } = {}) {
    const config = await this.findOne(id, businessId);
    this.assertSupported(config);
    const effectiveBusinessId = businessId || 'default';
    const readable = await readableBusinessIds(this.repo.manager, businessId);
    const isConvs = config.dataType === 'conversations';

    if (!isConvs) {
      const totalContacts = await this.contactRepo.count({ where: { businessId: In(readable) } });
      if (totalContacts === 0) {
        await this.ensureContactsFromConversations(readable, effectiveBusinessId);
      }
    }

    const total = isConvs
      ? await this.convRepo.count({ where: { businessId: In(readable) } })
      : await this.contactRepo.count({ where: { businessId: In(readable) } });

    if (format === 'json') {
      const take = opts.limit && opts.limit > 0 ? Math.min(opts.limit, SYNC_BATCH_SIZE) : 50;
      const records = isConvs
        ? (
            await this.convRepo.find({
              where: { businessId: In(readable) },
              order: { updatedAt: 'DESC', id: 'ASC' },
              take,
            })
          ).map(c => this.mapConversationRecord(c, config.provider))
        : (
            await this.contactRepo.find({
              where: { businessId: In(readable) },
              order: { createdAt: 'DESC', id: 'ASC' },
              take,
            })
          ).map(c => this.mapContactRecord(c, config.provider));
      return {
        data: records,
        total,
        mimeType: 'application/json',
        filename: `${isConvs ? 'conversations' : 'contacts'}-sync-${config.name}.json`,
      };
    }

    const headers = isConvs
      ? ['chatId', 'customerName', 'status', 'assignedAgent', 'lastMessage', 'unreadCount', 'lastMessageAt']
      : ['name', 'phone', 'email', 'notes', 'tags', 'city', 'createdAt'];
    const csvRows = [headers.join(',')];
    for (let skip = 0; ; skip += SYNC_BATCH_SIZE) {
      const batch = isConvs
        ? (
            await this.convRepo.find({
              where: { businessId: In(readable) },
              order: { updatedAt: 'DESC', id: 'ASC' },
              take: SYNC_BATCH_SIZE,
              skip,
            })
          ).map(c => this.mapConversationRecord(c, config.provider))
        : (
            await this.contactRepo.find({
              where: { businessId: In(readable) },
              order: { createdAt: 'DESC', id: 'ASC' },
              take: SYNC_BATCH_SIZE,
              skip,
            })
          ).map(c => this.mapContactRecord(c, config.provider));
      for (const r of batch) {
        const recordForCsv = {
          ...r,
          ...(typeof r.tags === 'string' && !isConvs ? { tags: r.tags.replace(/, /g, '; ') } : {}),
        };
        csvRows.push(
          headers.map(h => csvCell(scalarToString((recordForCsv as Record<string, unknown>)[h] || ''))).join(','),
        );
      }
      if (batch.length < SYNC_BATCH_SIZE) break;
    }

    return {
      data: csvRows.join('\n'),
      total,
      mimeType: 'text/csv',
      filename: `${isConvs ? 'conversations' : 'contacts'}-sync-${config.name}.csv`,
    };
  }

  async remove(id: string, businessId: string) {
    const config = await this.findOne(id, businessId);
    await this.repo.remove(config);
  }

  getSupportedProviders() {
    return [
      {
        provider: SyncProvider.GOOGLE_SHEETS,
        label: 'Google Sheets',
        dataTypes: ['contacts', 'conversations'],
        description: 'Send contacts or conversations to Google Sheets via Apps Script',
      },
      {
        provider: SyncProvider.ZOHO_CRM,
        label: 'Zoho CRM',
        dataTypes: ['contacts'],
        description: 'Send contacts to a Zoho CRM webhook URL',
      },
      {
        provider: SyncProvider.HUBSPOT,
        label: 'HubSpot',
        dataTypes: ['contacts'],
        description: 'Send contacts to a HubSpot webhook URL',
      },
      {
        provider: SyncProvider.SALESFORCE,
        label: 'Salesforce',
        dataTypes: ['contacts'],
        description: 'Send contacts to a Salesforce webhook URL',
      },
      {
        provider: SyncProvider.WEBHOOK,
        label: 'Webhook / Zapier / Make',
        dataTypes: ['contacts', 'conversations'],
        description: 'Send batches of contacts or chats to custom HTTP webhooks or Zapier/Make',
      },
    ];
  }
}
