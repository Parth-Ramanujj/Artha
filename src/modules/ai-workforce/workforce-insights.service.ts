import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  type Type,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, MoreThanOrEqual, Repository } from 'typeorm';
import { AuthService } from '../auth/auth.service';
import { AuditService } from '../audit/audit.service';
import { AuditSeverity } from '../audit/entities/audit-log.entity';
import { WalletService } from '../wallet/wallet.service';
import { SessionService } from '../session/session.service';
import { SessionStatus } from '../session/entities/session.entity';
import { SalesAgentService } from '../sales-agent/sales-agent.service';
import type { UpdateSalesAgentConfigDto } from '../sales-agent/dto/sales-agent.dto';
import { IntegrationService } from '../integrations/integration.service';
import { IntegrationType } from '../integrations/entities/integration.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { WorkforceLimitsService } from './workforce-limits.service';
import { AiWorkforceService, textDate, type HireStatus, type HireView } from './ai-workforce.service';
import type {
  ConnectCloudWhatsappDto,
  ConnectBrevoMailboxDto,
  ConnectMailboxDto,
  ConnectService,
  WhatsappAssistantDto,
} from './ai-workforce.dto';
import { GoogleWorkspaceService } from '../integrations/google/google-workspace.service';
import { SocialAutomationService } from '../social-automation/social-automation.service';
import { NO_DASHBOARD } from '../../common/utils/connect-result-page';
import { AiService } from '../ai/ai.service';

const DAY_MS = 86_400_000;
const PERIOD_DAYS = { '7d': 7, '30d': 30, '90d': 90 } as const;
export type InsightPeriod = keyof typeof PERIOD_DAYS;

export interface HireQuery {
  /** A partner's id; null = only the super admin's own hires; undefined = every hire. */
  partnerId?: string | null;
  status?: HireStatus;
  agentId?: string;
  customerId?: string;
  /** Customer name contains this text. */
  q?: string;
  /** Hires changed at or after this time (for syncing). */
  updatedSince?: Date;
  limit?: number;
  offset?: number;
}

export interface PageQuery {
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

/**
 * What a partner paid for hires (less refunds) and what was topped up (payments, and manual entries with their
 * corrections) since `since`, in paise. Built on the entity (not the raw table
 * name) so TypeORM quotes the camelCase columns: Postgres folds unquoted names to lowercase and fails.
 */
export const partnerMoneyQuery = (data: DataSource, businessId: string, since: Date) =>
  data
    .getRepository(WalletTransaction)
    .createQueryBuilder('t')
    .select(
      'COALESCE(SUM(CASE WHEN t.reference LIKE :hire OR t.reference LIKE :refund THEN 0 - t.amountPaise ELSE 0 END), 0)',
      'spent',
    )
    .addSelect(
      'COALESCE(SUM(CASE WHEN t.reference LIKE :adj OR t.type = :recharge THEN t.amountPaise ELSE 0 END), 0)',
      'credited',
    )
    .where('t.businessId = :businessId AND t.createdAt >= :since AND t.status = :ok', {
      businessId,
      since,
      ok: 'success',
    })
    .setParameters({ hire: 'workforce-%', refund: 'refund:workforce-%', adj: 'adj:%', recharge: 'recharge' });

const page = (limit = 50, offset = 0) => ({ take: Math.min(Math.max(limit, 1), 200), skip: Math.max(offset, 0) });

/** Sales emails through the partner's Brevo account are for trying the autopilot: a few an hour at most. */
const BREVO_TEST_PER_HOUR = 5;

/**
 * Reading and running a partner's business: paged hire queries, usage against plan limits, activity logs,
 * the wallet ledger and an overview for the super admin; plus the managed setup a partner does for its
 * customers (the sales agent's settings, the customer's WhatsApp number). Every partner call is limited to
 * that partner's own customers and hires.
 */
@Injectable()
export class WorkforceInsightsService {
  constructor(
    @InjectRepository(WorkforcePartner, 'data') private readonly partners: Repository<WorkforcePartner>,
    @InjectRepository(WorkforceCustomer, 'data') private readonly customers: Repository<WorkforceCustomer>,
    @InjectRepository(WorkforceHire, 'data') private readonly hires: Repository<WorkforceHire>,
    @InjectDataSource('data') private readonly data: DataSource,
    private readonly workforce: AiWorkforceService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly wallet: WalletService,
    private readonly moduleRef: ModuleRef,
    private readonly limits: WorkforceLimitsService,
  ) {}

  // ── hires ──

  async queryHires(f: HireQuery): Promise<{ items: HireView[]; total: number }> {
    const qb = this.hires.createQueryBuilder('h');
    if (f.partnerId === null) qb.andWhere('h.partnerId IS NULL');
    else if (f.partnerId) qb.andWhere('h.partnerId = :partnerId', { partnerId: f.partnerId });
    if (f.agentId) qb.andWhere('h.agentId = :agentId', { agentId: f.agentId });
    if (f.customerId) qb.andWhere('h.customerBusinessId = :customerId', { customerId: f.customerId });
    if (f.updatedSince) qb.andWhere('h.updatedAt >= :since', { since: f.updatedSince });
    const now = textDate(new Date());
    if (f.status === 'stopped') qb.andWhere('h.stoppedAt IS NOT NULL');
    else if (f.status === 'active') qb.andWhere('h.stoppedAt IS NULL AND h.endsAt > :now', { now });
    else if (f.status === 'expired') qb.andWhere('h.stoppedAt IS NULL AND h.endsAt <= :now', { now });
    if (f.q?.trim()) {
      const ids = await this.customerIdsMatching(f.q.trim(), f.partnerId);
      if (!ids.length) return { items: [], total: 0 };
      qb.andWhere('h.customerBusinessId IN (:...ids)', { ids });
    }
    const { take, skip } = page(f.limit, f.offset);
    const [rows, total] = await qb.orderBy('h.createdAt', 'DESC').take(take).skip(skip).getManyAndCount();
    const names = await this.workforce.customerNames(
      rows.map(r => r.customerBusinessId),
      !f.partnerId,
    );
    return { items: rows.map(r => this.workforce.view(r, names)), total };
  }

  private async customerIdsMatching(q: string, partnerId: string | null | undefined): Promise<string[]> {
    const like = `%${q.toLowerCase().replace(/[\\%_]/g, '')}%`;
    const fromCustomers = this.customers
      .createQueryBuilder('c')
      .select('c.businessId', 'id')
      .where('LOWER(c.name) LIKE :like', { like });
    if (partnerId) fromCustomers.andWhere('c.partnerId = :partnerId', { partnerId });
    const ids = (await fromCustomers.limit(500).getRawMany<{ id: string }>()).map(r => r.id);
    if (!partnerId) {
      const workspaces = await this.data
        .createQueryBuilder()
        .select('b.id', 'id')
        .from('businesses', 'b')
        .where('LOWER(b.name) LIKE :like', { like })
        .limit(500)
        .getRawMany<{ id: string }>();
      ids.push(...workspaces.map(r => r.id));
    }
    return [...new Set(ids)];
  }

  /**
   * Usage next to the limits: `limits` are the partner's own limits for this hire, `caps` what is in force
   * (the lower of those and the super admin's). AI replies = answers sent on WhatsApp chats (when used up, the
   * customer is told once that the team will answer and the chat goes to the team); posts = posts that went live
   * on Instagram, Facebook, YouTube, LinkedIn or X (when used up, publish now answers 403 and scheduled posts wait);
   * leads = new businesses found (and lookups, see LIMIT_METRICS) today (IST day) and this 30-day cycle from the
   * hire start; call minutes this cycle.
   */
  async usage(hireId: string, partner: WorkforcePartner | null) {
    const hire = await this.hires.findOne({ where: partner ? { id: hireId, partnerId: partner.id } : { id: hireId } });
    if (!hire) throw new NotFoundException('Hire not found');
    const { caps, used, period } = await this.limits.usageOf(hire);
    return { hireId: hire.id, agentId: hire.agentId, limits: hire.limits ?? {}, caps, used, period };
  }

  // ── logs and money ──

  /** The partner's own keys plus every agent key it hired: what its activity log covers. */
  private async keyIdsOf(partner: WorkforcePartner): Promise<string[]> {
    const own = await this.auth.findByBusinessIds([partner.businessId]);
    const hired = await this.hires.find({ where: { partnerId: partner.id }, select: { id: true } });
    return [...own.map(k => k.id), ...hired.map(h => h.id)];
  }

  async activity(partner: WorkforcePartner, f: PageQuery & { severity?: AuditSeverity; q?: string }) {
    const { take, skip } = page(f.limit, f.offset);
    const { data, total } = await this.audit.findAll({
      apiKeyIds: await this.keyIdsOf(partner),
      severity: f.severity,
      startDate: f.from,
      endDate: f.to,
      pathContains: f.q?.trim() || undefined,
      limit: take,
      offset: skip,
    });
    return {
      items: data.map(r => ({
        id: r.id,
        createdAt: r.createdAt,
        action: r.action,
        severity: r.severity,
        apiKeyId: r.apiKeyId,
        apiKeyName: r.apiKeyName,
        method: r.method,
        path: r.path,
        statusCode: r.statusCode,
        durationMs: (r.metadata as { durationMs?: number } | null)?.durationMs ?? null,
        error: r.errorMessage,
      })),
      total,
    };
  }

  ledger(partner: WorkforcePartner, f: PageQuery) {
    const { take, skip } = page(f.limit, f.offset);
    return this.wallet.transactions(partner.businessId, { limit: take, offset: skip, from: f.from, to: f.to });
  }

  /** The super admin's one-screen summary of a partner for the chosen period. */
  async overview(partnerId: string, period: InsightPeriod = '30d') {
    const partner = await this.partners.findOne({ where: { id: partnerId } });
    if (!partner) throw new NotFoundException('Partner not found');
    const days = PERIOD_DAYS[period] ?? 30;
    const since = new Date(Date.now() - days * DAY_MS);
    const now = textDate(new Date());

    const count = (extra: (qb: ReturnType<Repository<WorkforceHire>['createQueryBuilder']>) => void) => {
      const qb = this.hires.createQueryBuilder('h').where('h.partnerId = :id', { id: partner.id });
      extra(qb);
      return qb.getCount();
    };
    const [active, expired, stopped, newHires, customers] = await Promise.all([
      count(qb => qb.andWhere('h.stoppedAt IS NULL AND h.endsAt > :now', { now })),
      count(qb => qb.andWhere('h.stoppedAt IS NULL AND h.endsAt <= :now', { now })),
      count(qb => qb.andWhere('h.stoppedAt IS NOT NULL')),
      count(qb => qb.andWhere('h.createdAt >= :since', { since })),
      this.customers.count({ where: { partnerId: partner.id } }),
    ]);

    // Money: the partner's wallet charges and refunds for hires in the period, in rupees.
    const money = await partnerMoneyQuery(this.data, partner.businessId, since).getRawOne<{
      spent: string | number;
      credited: string | number;
    }>();

    const byAgent = await this.hires
      .createQueryBuilder('h')
      .select('h.agentId', 'agentId')
      .addSelect('COUNT(*)', 'hires')
      .where('h.partnerId = :id AND h.stoppedAt IS NULL AND h.endsAt > :now', { id: partner.id, now })
      .groupBy('h.agentId')
      .getRawMany<{ agentId: string; hires: string | number }>();

    const created = await this.hires.find({
      where: { partnerId: partner.id, createdAt: MoreThanOrEqual(since) },
      select: { createdAt: true },
    });
    const perDay = new Map<string, number>();
    for (let d = 0; d < days; d++)
      perDay.set(new Date(since.getTime() + (d + 1) * DAY_MS).toISOString().slice(0, 10), 0);
    for (const h of created) {
      const key = h.createdAt.toISOString().slice(0, 10);
      perDay.set(key, (perDay.get(key) ?? 0) + 1);
    }

    const keyIds = await this.keyIdsOf(partner);
    const calls = await this.audit.countByKeys(keyIds, since);
    const keys = await this.auth.usageOf(keyIds);

    return {
      partner: { id: partner.id, name: partner.name, isActive: partner.isActive, maxCustomers: partner.maxCustomers },
      period,
      customers,
      hires: { active, expired, stopped, new: newHires },
      activeByAgent: byAgent.map(r => ({ agentId: r.agentId, hires: Number(r.hires) })),
      walletBalance: (await this.wallet.getWallet(partner.businessId)).balancePaise / 100,
      spent: Number(money?.spent ?? 0) / 100,
      credited: Number(money?.credited ?? 0) / 100,
      requests: calls.requests,
      errors: calls.errors,
      lifetimeApiCalls: keys.reduce((sum, k) => sum + (k.usageCount ?? 0), 0),
      lastUsedAt: keys.reduce<Date | null>(
        (last, k) => (k.lastUsedAt && (!last || k.lastUsedAt > last) ? k.lastUsedAt : last),
        null,
      ),
      hiresPerDay: [...perDay].map(([day, hires]) => ({ day, hires })),
    };
  }

  // ── managed setup of a partner's customers ──

  private async ownCustomer(partner: WorkforcePartner, customerId: string) {
    const customer = await this.customers.findOne({ where: { businessId: customerId, partnerId: partner.id } });
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  private async assertHired(customerId: string, agentIds: string[], agent = 'the sales agent') {
    const running = await this.hires
      .createQueryBuilder('h')
      .where('h.customerBusinessId = :customerId AND h.agentId IN (:...agentIds)', { customerId, agentIds })
      .andWhere('h.stoppedAt IS NULL AND h.endsAt > :now', { now: textDate(new Date()) })
      .getCount();
    if (!running) throw new ForbiddenException(`Hire ${agent} (or the full team) for this customer first`);
  }

  private salesAgent(): SalesAgentService {
    try {
      return this.moduleRef.get(SalesAgentService, { strict: false });
    } catch {
      throw new ServiceUnavailableException('The sales agent is switched off on this server');
    }
  }

  private sessions(): SessionService {
    return this.moduleRef.get(SessionService, { strict: false });
  }

  async salesConfig(partner: WorkforcePartner, customerId: string) {
    await this.ownCustomer(partner, customerId);
    const service = this.salesAgent();
    return { config: await service.getConfig(customerId), channels: service.availableChannels() };
  }

  async updateSalesConfig(partner: WorkforcePartner, customerId: string, dto: UpdateSalesAgentConfigDto) {
    await this.ownCustomer(partner, customerId);
    await this.assertHired(customerId, ['sales', 'team']);
    // The sales agent may only send from this customer's own WhatsApp number.
    const sessionId = (dto.whatsapp as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof sessionId === 'string' && sessionId) {
      const session = await this.sessions()
        .findOne(sessionId)
        .catch(() => null);
      if (session?.businessId !== customerId) {
        throw new BadRequestException('whatsapp.sessionId must be a WhatsApp number of this customer');
      }
    }
    return this.salesAgent().updateConfig(customerId, dto);
  }

  /** The customer's WhatsApp numbers, with a QR code while one is waiting to be scanned. */
  async whatsapp(partner: WorkforcePartner, customerId: string) {
    await this.ownCustomer(partner, customerId);
    const sessions = await this.sessions().findAll(null, { limit: 20 }, customerId);
    await this.sendSalesFrom(customerId, sessions.find(s => s.status === SessionStatus.READY)?.id);
    return Promise.all(
      sessions.map(async s => ({
        id: s.id,
        name: s.name,
        status: s.status,
        phone: s.phone,
        qrCode:
          s.status === SessionStatus.QR_READY
            ? await this.sessions()
                .getQRCode(s.id)
                .then(r => r.qrCode)
                .catch(() => null)
            : null,
      })),
    );
  }

  /** A scanned number becomes the sales agent's sender when it has none: nobody had to copy its id over. */
  private async sendSalesFrom(customerId: string, sessionId: string | undefined) {
    if (!sessionId) return;
    const hired = await this.assertHired(customerId, ['sales', 'team']).then(
      () => true,
      () => false,
    );
    if (!hired) return;
    const sales = this.salesAgent();
    if ((await sales.getConfig(customerId)).whatsapp?.sessionId) return;
    await sales.updateConfig(customerId, { whatsapp: { enabled: true, sessionId } });
  }

  /**
   * Connect the customer's WhatsApp: reuses the customer's number if it has one (starting it again when
   * it dropped), otherwise creates one. Poll GET for the QR code and status.
   */
  async connectWhatsapp(partner: WorkforcePartner, customerId: string) {
    await this.ownCustomer(partner, customerId);
    const sessions = this.sessions();
    const existing = (await sessions.findAll(null, { limit: 1 }, customerId))[0];
    const session =
      existing ??
      (await sessions.create({ name: `wf-${customerId.slice(0, 8)}-${randomUUID().slice(0, 6)}` }, customerId));
    if (session.status !== SessionStatus.READY) {
      await sessions.start(session.id).catch(err => {
        // Already starting is fine: the caller polls for the QR code.
        if (!(err instanceof BadRequestException)) throw err;
      });
    }
    return (await this.whatsapp(partner, customerId)).find(s => s.id === session.id) ?? null;
  }

  /**
   * The customer's own number on the official WhatsApp Cloud API. Meta checks the token and number first;
   * the number then becomes the sales agent's sender, and a new token for the same number replaces the old one.
   */
  async connectCloudWhatsapp(partner: WorkforcePartner, customerId: string, dto: ConnectCloudWhatsappDto) {
    await this.ownCustomer(partner, customerId);
    const cloudApi = { accessToken: dto.accessToken, phoneNumberId: dto.phoneNumberId, wabaId: dto.wabaId };
    const res = await fetch(`https://graph.facebook.com/v21.0/${dto.phoneNumberId}?fields=display_phone_number`, {
      headers: { Authorization: `Bearer ${dto.accessToken}` },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res) throw new BadRequestException('Meta could not be reached. Please try again in a minute.');
    if (!res.ok) throw new BadRequestException('Meta did not accept this access token and phone number ID');
    const sessions = this.sessions();
    const old = (await sessions.findAll(null, { limit: 20 }, customerId)).find(
      s => (s.config?.cloudApi as { phoneNumberId?: string } | undefined)?.phoneNumberId === dto.phoneNumberId,
    );
    if (old) await sessions.delete(old.id);
    const session = await sessions.create(
      {
        name: `wf-${customerId.slice(0, 8)}-cloud-${randomUUID().slice(0, 6)}`,
        engineType: 'cloud-api',
        config: { cloudApi },
      },
      customerId,
    );
    await sessions.start(session.id);
    const hired = await this.assertHired(customerId, ['sales', 'team']).then(
      () => true,
      () => false,
    );
    if (hired) await this.salesAgent().updateConfig(customerId, { whatsapp: { enabled: true, sessionId: session.id } });
    return (await this.whatsapp(partner, customerId)).find(s => s.id === session.id) ?? null;
  }

  /**
   * The customer's own mailbox for the sales agent's emails: checks the SMTP login, saves it as the customer's
   * email integration (one, updated in place) and switches the email channel on. The password is never returned.
   */
  async connectMailbox(partner: WorkforcePartner, customerId: string, dto: ConnectMailboxDto) {
    await this.ownCustomer(partner, customerId);
    await this.assertHired(customerId, ['sales', 'team']);
    const config = {
      host: dto.host,
      port: dto.port ?? 587,
      username: dto.username,
      password: dto.password,
      fromAddress: dto.fromAddress,
      fromName: dto.fromName ?? '',
    };
    const check = await this.integrations().verifySmtp(config);
    if (!check.success) throw new BadRequestException(check.message);
    await this.useSalesMailbox(customerId, IntegrationType.EMAIL_SMTP, config, 0);
    return { connected: true, fromAddress: dto.fromAddress, host: dto.host };
  }

  /** The partner's Brevo account sends the customer's sales emails over HTTPS; replies go to the customer. */
  async connectBrevoMailbox(partner: WorkforcePartner, customerId: string, dto: ConnectBrevoMailboxDto) {
    await this.ownCustomer(partner, customerId);
    await this.assertHired(customerId, ['sales', 'team']);
    const config = {
      apiKey: dto.apiKey,
      fromAddress: dto.fromAddress,
      fromName: dto.fromName ?? '',
      replyTo: dto.replyTo ?? '',
    };
    const check = await this.integrations().verifyBrevo(config);
    if (!check.success) throw new BadRequestException(check.message);
    await this.useSalesMailbox(customerId, IntegrationType.EMAIL_BREVO, config, BREVO_TEST_PER_HOUR);
    return {
      connected: true,
      fromAddress: dto.fromAddress,
      replyTo: dto.replyTo ?? null,
      maxPerHour: BREVO_TEST_PER_HOUR,
    };
  }

  /** Saves the customer's one sales mailbox of this type (updated in place) and switches email on with it;
   *  maxHourlySends 0 means only the daily limit applies. */
  private async useSalesMailbox(
    customerId: string,
    type: IntegrationType,
    config: Record<string, unknown>,
    maxHourlySends: number,
  ) {
    const integrations = this.integrations();
    const existing = (await integrations.findAll(customerId, type)).find(i => i.businessId === customerId);
    const saved = existing
      ? await integrations.update(existing.id, customerId, { config })
      : await integrations.create(customerId, { type, name: 'Sales mailbox', config });
    await this.salesAgent().updateConfig(customerId, {
      email: { enabled: true, integrationId: saved.id, maxHourlySends },
    });
  }

  /** Saarthi on her own: whether the AI answers the customer's WhatsApp chats, and its instructions. */
  async whatsappAssistant(partner: WorkforcePartner, customerId: string) {
    await this.ownCustomer(partner, customerId);
    const config = await this.moduleRef.get(AiService, { strict: false }).getConfig(customerId);
    return { enabled: config.enabled, instructions: config.systemPrompt ?? '' };
  }

  async updateWhatsappAssistant(partner: WorkforcePartner, customerId: string, dto: WhatsappAssistantDto) {
    await this.ownCustomer(partner, customerId);
    // Switching off always works, also after the hire ended.
    if (dto.enabled) await this.assertHired(customerId, ['whatsapp', 'team'], 'Saarthi (WhatsApp agent)');
    const config = await this.moduleRef.get(AiService, { strict: false }).updateConfig(customerId, {
      enabled: dto.enabled,
      ...(dto.instructions?.trim() ? { systemPrompt: dto.instructions.trim() } : {}),
    });
    return { enabled: config.enabled, instructions: config.systemPrompt ?? '' };
  }

  private integrations(): IntegrationService {
    try {
      return this.moduleRef.get(IntegrationService, { strict: false });
    } catch {
      throw new ServiceUnavailableException('Email is switched off on this server');
    }
  }

  private service<T>(type: Type<T>, what: string): T {
    try {
      return this.moduleRef.get(type, { strict: false });
    } catch {
      throw new ServiceUnavailableException(`${what} is switched off on this server`);
    }
  }

  /**
   * A sign-in link for the customer to open: Google Business for Kirti; YouTube, Instagram or LinkedIn for
   * Mira. It ends on a "connected, close this window" page; the connection then shows in connections().
   */
  async connectLink(partner: WorkforcePartner, customerId: string, what: ConnectService, serverOrigin: string) {
    await this.ownCustomer(partner, customerId);
    if (what === 'google_business' || what === 'youtube') {
      await (what === 'youtube'
        ? this.assertHired(customerId, ['social', 'team'], 'Mira (social media agent)')
        : this.assertHired(customerId, ['google', 'team'], 'Kirti (Google Business agent)'));
      const google = this.service(GoogleWorkspaceService, 'Google sign-in');
      const services = [what === 'youtube' ? 'youtube' : 'business'];
      return google.startAuth(customerId, { services }, NO_DASHBOARD, serverOrigin);
    }
    await this.assertHired(customerId, ['social', 'team'], 'Mira (social media agent)');
    const social = this.service(SocialAutomationService, 'Social media');
    return what === 'instagram'
      ? social.instagramConnectUrl(customerId, serverOrigin, NO_DASHBOARD)
      : social.linkedinConnectUrl(customerId, serverOrigin, NO_DASHBOARD);
  }

  /** The customer's Google connections and social accounts (no tokens), to see what is connected. */
  async connections(partner: WorkforcePartner, customerId: string) {
    await this.ownCustomer(partner, customerId);
    const google = (await this.integrations().findAll(customerId))
      .filter(i => i.businessId === customerId && i.type.startsWith('google_'))
      .map(i => ({
        id: i.id,
        type: i.type,
        name: i.name,
        status: i.status,
        error: i.lastError,
        createdAt: i.createdAt,
      }));
    const social = (await this.service(SocialAutomationService, 'Social media').listAccounts(customerId)).map(a => ({
      id: a.id,
      platform: a.platform,
      name: a.accountName,
      status: a.status,
      tokenExpiresAt: a.tokenExpiresAt,
      createdAt: a.createdAt,
    }));
    return { google, social };
  }

  /** Deletes a customer of the partner with its business; its WhatsApp numbers are logged out first. */
  deleteCustomer(partner: WorkforcePartner, customerId: string): Promise<void> {
    return this.workforce.removeCustomer(partner, customerId, async () => {
      for (const s of await this.sessions().findAll(null, {}, customerId)) await this.sessions().delete(s.id);
    });
  }

  /** Customers of a partner, optionally the one with this externalId (exact). */
  listCustomers(partner: WorkforcePartner, f: { externalId?: string; limit?: number; offset?: number }) {
    const { take, skip } = page(f.limit ?? 200, f.offset);
    return this.customers.find({
      where: { partnerId: partner.id, ...(f.externalId ? { externalId: f.externalId } : {}) },
      order: { createdAt: 'DESC' },
      take,
      skip,
    });
  }
}
