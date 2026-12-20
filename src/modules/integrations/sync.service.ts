import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, In, Repository } from 'typeorm';
import { SyncConfig, SyncProvider, SyncStatus } from './entities/sync-config.entity';
import { CreateSyncConfigDto, UpdateSyncConfigDto } from './dto/sync-config.dto';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { csvCell } from '../../common/utils/csv';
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
    return this.repo.save(config);
  }

  async triggerSync(id: string, businessId: string) {
    const config = await this.findOne(id, businessId);
    if (!config.enabled) throw new BadRequestException('Sync is disabled');
    this.assertSupported(config);
    const effectiveBusinessId = businessId || 'default';
    const readable = await readableBusinessIds(this.repo.manager, businessId);

    // Fetch real records based on configured dataType
    let records: Array<Record<string, unknown>>;

    if (config.dataType === 'conversations') {
      const convs = await this.convRepo.find({
        where: { businessId: In(readable) },
        order: { updatedAt: 'DESC' },
      });
      records = convs.map(c => ({
        chatId: c.chatId,
        customerName: c.chatName || c.chatId.replace(/@.*$/, ''),
        status: c.status,
        assignedAgent: c.assignedName || c.assignedTo || 'Unassigned',
        lastMessage: c.lastMessagePreview || '',
        unreadCount: c.unreadCount,
        lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : '',
        syncedAt: new Date().toISOString(),
      }));
    } else {
      // Default: contacts
      let contacts = await this.contactRepo.find({
        where: { businessId: In(readable) },
        order: { createdAt: 'DESC' },
      });

      // If contacts table has 0 rows, extract contacts from actual conversations!
      if (contacts.length === 0) {
        const convs = await this.convRepo.find({
          where: { businessId: In(readable) },
          order: { updatedAt: 'DESC' },
        });

        const contactsToInsert = convs.map(c => {
          const rawPhone = phoneOfChat(c.chatId);
          return this.contactRepo.create({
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
        });

        const seen = new Set<string>();
        const uniqueContactsToInsert = contactsToInsert.filter(c => {
          if (!c.waContactId || seen.has(c.waContactId)) return false;
          seen.add(c.waContactId);
          return true;
        });

        contacts = uniqueContactsToInsert;
        for (const item of uniqueContactsToInsert) {
          try {
            await this.contactRepo.save(item);
          } catch {
            // ignore unique constraint
          }
        }
      }

      records = contacts.map(c => ({
        name: c.name || 'Customer',
        phone: c.phone || phoneOfChat(c.waContactId),
        email: c.email || '',
        notes: c.notes || '',
        tags: c.tags ? c.tags.join(', ') : '',
        city: c.metadata?.city || c.metadata?.location || '',
        syncedAt: new Date().toISOString(),
      }));
    }

    // Check if target webhook or Google Sheet script URL is configured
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
        sampleRecords: records.slice(0, 3),
      };
    }

    let sent = 0;
    try {
      do {
        const batch = records.slice(sent, sent + SYNC_BATCH_SIZE);
        await this.sendBatch(scalarToString(targetUrl), config, batch);
        sent += batch.length;
      } while (sent < records.length);
    } catch (err) {
      config.lastError = `Dispatch failed: ${err instanceof Error ? err.message : String(err)}`;
      if (sent > 0) config.lastError += ` (${sent} of ${records.length} records were sent)`;
      config.errorCount = (config.errorCount || 0) + 1;
      config.syncedCount = (config.syncedCount || 0) + sent;
      config.status = SyncStatus.ERROR;
      await this.repo.save(config);
      throw new BadRequestException(config.lastError);
    }

    config.lastError = null;
    config.status = SyncStatus.ACTIVE;
    config.lastSyncAt = new Date();
    config.syncedCount = (config.syncedCount || 0) + records.length;
    await this.repo.save(config);

    this.logger.log(
      `Sync executed for ${config.provider} - ${config.name} (${records.length} ${config.dataType} records synced)`,
    );

    return {
      success: true,
      configId: config.id,
      provider: config.provider,
      name: config.name,
      dataType: config.dataType,
      recordsSynced: records.length,
      lastSyncAt: config.lastSyncAt,
      status: config.status,
      destination: scalarToString(targetUrl),
      sampleRecords: records.slice(0, 3),
    };
  }

  private async sendBatch(targetUrl: string, config: SyncConfig, records: Array<Record<string, unknown>>) {
    try {
      const response = await withSafeFetch(
        targetUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Artha-SyncEngine/1.0',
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
        res => ({ ok: res.ok, status: res.status, statusText: res.statusText }),
        { guard: isSsrfProtectionEnabled() },
      );
      if (!response.ok) {
        throw new Error(`Target endpoint returned HTTP ${response.status}: ${response.statusText}`);
      }
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new Error(redactSsrfError(err, this.logger, 'sync batch'), { cause: err });
      }
      throw err;
    }
  }

  async exportData(id: string, businessId: string, format: 'json' | 'csv' = 'json') {
    const config = await this.findOne(id, businessId);
    this.assertSupported(config);
    const effectiveBusinessId = businessId || 'default';
    const readable = await readableBusinessIds(this.repo.manager, businessId);

    if (config.dataType === 'conversations') {
      const convs = await this.convRepo.find({
        where: { businessId: In(readable) },
        order: { updatedAt: 'DESC' },
      });
      const records = convs.map(c => ({
        chatId: c.chatId,
        customerName: c.chatName || c.chatId.replace(/@.*$/, ''),
        status: c.status,
        assignedAgent: c.assignedName || c.assignedTo || 'Unassigned',
        lastMessage: c.lastMessagePreview || '',
        unreadCount: c.unreadCount,
        lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : '',
      }));

      if (format === 'csv') {
        const headers = [
          'chatId',
          'customerName',
          'status',
          'assignedAgent',
          'lastMessage',
          'unreadCount',
          'lastMessageAt',
        ];
        const csvRows = [headers.join(',')];
        for (const r of records) {
          csvRows.push(headers.map(h => csvCell(scalarToString((r as Record<string, unknown>)[h] || ''))).join(','));
        }
        return { data: csvRows.join('\n'), mimeType: 'text/csv', filename: `conversations-sync-${config.name}.csv` };
      }
      return { data: records, mimeType: 'application/json', filename: `conversations-sync-${config.name}.json` };
    }

    // Default: contacts
    let contacts = await this.contactRepo.find({
      where: { businessId: In(readable) },
      order: { createdAt: 'DESC' },
    });

    if (contacts.length === 0) {
      const convs = await this.convRepo.find({
        where: { businessId: In(readable) },
        order: { updatedAt: 'DESC' },
      });
      contacts = convs.map(c => {
        const rawPhone = phoneOfChat(c.chatId);
        return this.contactRepo.create({
          businessId: effectiveBusinessId,
          waContactId: c.chatId,
          phone: rawPhone || null,
          name: c.chatName || (rawPhone ? `WhatsApp (+${rawPhone})` : 'Customer'),
          notes: 'WhatsApp Conversation Lead',
          tags: ['whatsapp', 'inbound'],
        });
      });
    }

    const records = contacts.map(c => ({
      name: c.name || 'Customer',
      phone: c.phone || phoneOfChat(c.waContactId),
      email: c.email || '',
      notes: c.notes || '',
      tags: c.tags ? c.tags.join('; ') : '',
      city: c.metadata?.city || c.metadata?.location || '',
      createdAt: c.createdAt ? c.createdAt.toISOString() : '',
    }));

    if (format === 'csv') {
      const headers = ['name', 'phone', 'email', 'notes', 'tags', 'city', 'createdAt'];
      const csvRows = [headers.join(',')];
      for (const r of records) {
        csvRows.push(headers.map(h => csvCell(scalarToString((r as Record<string, unknown>)[h] || ''))).join(','));
      }
      return { data: csvRows.join('\n'), mimeType: 'text/csv', filename: `contacts-sync-${config.name}.csv` };
    }

    return { data: records, mimeType: 'application/json', filename: `contacts-sync-${config.name}.json` };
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
        description: 'Real-time two-way synchronization with Google Sheets',
      },
      {
        provider: SyncProvider.ZOHO_CRM,
        label: 'Zoho CRM',
        dataTypes: ['contacts'],
        description: 'Automated contact sync with Zoho CRM',
      },
      {
        provider: SyncProvider.HUBSPOT,
        label: 'HubSpot',
        dataTypes: ['contacts'],
        description: 'Contact synchronization with HubSpot',
      },
      {
        provider: SyncProvider.SALESFORCE,
        label: 'Salesforce',
        dataTypes: ['contacts'],
        description: 'WhatsApp contact sync with Salesforce',
      },
      {
        provider: SyncProvider.WEBHOOK,
        label: 'Webhook / Zapier / Make',
        dataTypes: ['contacts', 'conversations'],
        description: 'Send live batches of contacts or chats to custom HTTP webhooks or Zapier/Make automation',
      },
    ];
  }
}
