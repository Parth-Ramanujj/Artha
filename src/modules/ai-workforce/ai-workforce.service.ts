import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { EntityManager, IsNull, In, MoreThan, Repository } from 'typeorm';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { AuthService } from '../auth/auth.service';
import { pagesOf } from '../auth/features';
import { KeyedAsyncLock } from '../integration/ordering-lock';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { WalletService } from '../wallet/wallet.service';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import {
  capsFor,
  CATALOG_AGENTS,
  cleanCaps,
  DEFAULT_CATALOG,
  findAgent,
  periodPrice,
  wholesaleMonthly,
  type Caps,
  type CatalogAgent,
  type SavedCatalog,
} from './workforce-catalog';

const CATALOG_KEY = 'catalog';
const BILLING_KEY = 'billing';
const MAX_DAYS = 3650;
/** How far ahead a partner's hire may run while pricing is off, or a short test gives years for free. */
const TEST_DAYS = 30;
const STOPPED = 'A stopped hire cannot be renewed; hire the agent again';
const JUST_RENEWED = 'This hire was renewed a moment ago. Look at its new end date before you renew it again.';
export const HIRE_SOURCES = ['purchase', 'growth_plan', 'admin', 'direct'] as const;
export type HireSource = (typeof HIRE_SOURCES)[number];

export interface HireInput {
  customerBusinessId: string;
  agentId: string;
  days: number;
  price?: number;
  setupFee?: number;
  /** The caller's own id: the same id again returns the first hire and charges nothing. */
  requestId?: string;
  source?: HireSource;
  limits?: Record<string, number>;
}

export type HireStatus = 'active' | 'expired' | 'stopped';
export interface HireView extends WorkforceHire {
  status: HireStatus;
  agentName: string;
  customerName: string | null;
}

export interface HireResult {
  hire: HireView;
  apiKey: string | null;
  replayed?: true;
  /** Something to know about this hire, e.g. that the customer pays for an agent twice. */
  notice?: string;
}

export type RenewResult = HireView & { replayed?: true };

export interface PartnerUpdate {
  name?: string;
  contact?: string | null;
  maxCustomers?: number;
  discountPct?: number;
  agentPrices?: Record<string, number> | null;
  allowedAgents?: string[] | null;
  /** Usage caps per agent id for this partner's hires; null clears them all. */
  agentLimits?: Record<string, Caps> | null;
  isActive?: boolean;
}

const addDays = (from: Date, days: number) => new Date(from.getTime() + days * 86_400_000);

/**
 * A date as hire date columns store it: native timestamps on Postgres, ISO text on SQLite (DateTransformer).
 * Query-builder and find-operator values bypass the transformer, so comparisons must use this form.
 */
export const textDate = (d: Date): Date | string => (process.env.DATABASE_TYPE === 'postgres' ? d : d.toISOString());

/**
 * Selling AI agents: the price list, resellers (partners) and every hire. A hire is an API key limited
 * to the agent's features, scoped to the customer's business and expiring at the end of the plan.
 * Partners pay wholesale from their wallet; the super admin hires for free and records the price.
 */
@Injectable()
export class AiWorkforceService {
  private readonly hireLock = new KeyedAsyncLock();

  constructor(
    @InjectRepository(AiWorkforceSetting, 'data') private readonly settings: Repository<AiWorkforceSetting>,
    @InjectRepository(WorkforcePartner, 'data') private readonly partners: Repository<WorkforcePartner>,
    @InjectRepository(WorkforceCustomer, 'data') private readonly customers: Repository<WorkforceCustomer>,
    @InjectRepository(WorkforceHire, 'data') private readonly hires: Repository<WorkforceHire>,
    private readonly auth: AuthService,
    private readonly wallet: WalletService,
    private readonly businesses: BusinessService,
    private readonly audit: AuditService,
  ) {}

  /** Who did what to which partner or hire; the calling key and business are added from the request. */
  private record(action: AuditAction, metadata: Record<string, unknown>) {
    void this.audit.logInfo(action, { metadata });
  }

  // ── price list ──

  async savedCatalog(): Promise<SavedCatalog | null> {
    const row = await this.settings.findOne({ where: { key: CATALOG_KEY } });
    return row ? (JSON.parse(row.value) as SavedCatalog) : null;
  }

  async catalog(): Promise<SavedCatalog> {
    return (await this.savedCatalog()) ?? DEFAULT_CATALOG;
  }

  /** Pricing switch. Off = test mode: partner hires and renewals cost nothing. On unless switched off. */
  async billingEnabled(): Promise<boolean> {
    const row = await this.settings.findOne({ where: { key: BILLING_KEY } });
    return row ? (JSON.parse(row.value) as { enabled: boolean }).enabled : true;
  }

  async setBilling(enabled: boolean): Promise<{ enabled: boolean }> {
    await this.settings.save({ key: BILLING_KEY, value: JSON.stringify({ enabled }) });
    this.record(AuditAction.WORKFORCE_BILLING_CHANGED, { enabled });
    return { enabled };
  }

  /** What a partner's wallet pays for an agent over `days`, or 0 while pricing is switched off. */
  private async chargeFor(partner: WorkforcePartner, agentId: string, days: number, endsAt: Date): Promise<number> {
    if (!(await this.billingEnabled())) {
      if (endsAt > addDays(new Date(), TEST_DAYS)) {
        throw new BadRequestException(
          `Pricing is off (test mode): a free hire can run at most ${TEST_DAYS} days from today. Ask the platform owner to switch pricing on.`,
        );
      }
      return 0;
    }
    const catalog = await this.catalog();
    return periodPrice(wholesaleMonthly(catalog, agentId, partner), days, catalog.plans);
  }

  async saveCatalog(catalog: SavedCatalog): Promise<SavedCatalog> {
    // Of two entries for one agent or one length only the first would count, and the other look saved.
    const ids = catalog.agents.map(a => a.id);
    this.assertAgents(ids);
    if (!ids.length) throw new BadRequestException('The price list needs at least one agent');
    if (new Set(ids).size < ids.length) throw new BadRequestException('An agent is in the price list twice');
    if (new Set(catalog.plans.map(p => p.days)).size < catalog.plans.length) {
      throw new BadRequestException('Two plans have the same number of days');
    }
    const before = await this.catalog();
    catalog = {
      ...catalog,
      agents: catalog.agents.map(({ limits, ...a }) => {
        const caps = cleanCaps(a.id, limits);
        return caps ? { ...a, limits: caps } : a;
      }),
    };
    await this.settings.save({ key: CATALOG_KEY, value: JSON.stringify(catalog) });
    this.record(AuditAction.WORKFORCE_PRICES_CHANGED, { before, after: catalog });
    return catalog;
  }

  // ── partners (super admin) ──

  async listPartners() {
    const partners = await this.partners.find({ order: { createdAt: 'DESC' } });
    if (!partners.length) return [];
    const ids = partners.map(p => p.id);
    const perPartner = async (rows: Repository<WorkforceCustomer> | Repository<WorkforceHire>, where: object) => {
      const counted = await (rows as Repository<WorkforceHire>)
        .createQueryBuilder('r')
        .select('r.partnerId', 'id')
        .addSelect('COUNT(*)', 'n')
        .where({ partnerId: In(ids), ...where })
        .groupBy('r.partnerId')
        .getRawMany<{ id: string; n: string | number }>();
      return new Map(counted.map(c => [c.id, Number(c.n)]));
    };
    const running = { stoppedAt: IsNull(), endsAt: MoreThan(textDate(new Date()) as Date) };
    const [customers, active] = await Promise.all([perPartner(this.customers, {}), perPartner(this.hires, running)]);
    return Promise.all(
      partners.map(async p => ({
        ...p,
        walletBalance: (await this.wallet.getWallet(p.businessId)).balancePaise / 100,
        customerCount: customers.get(p.id) ?? 0,
        activeHires: active.get(p.id) ?? 0,
      })),
    );
  }

  private checkPartnerInput(dto: PartnerUpdate) {
    if (dto.allowedAgents) this.assertAgents(dto.allowedAgents);
    if (dto.agentPrices) {
      this.assertAgents(Object.keys(dto.agentPrices));
      const bad = Object.values(dto.agentPrices).some(v => typeof v !== 'number' || !(v >= 0 && v <= 10_000_000));
      if (bad) throw new BadRequestException('Agent prices must be numbers from 0 to 10,000,000');
    }
    if (dto.agentLimits) {
      this.assertAgents(Object.keys(dto.agentLimits));
      const clean: Record<string, Caps> = {};
      for (const [agentId, caps] of Object.entries(dto.agentLimits)) {
        const c = cleanCaps(agentId, caps);
        if (c) clean[agentId] = c;
      }
      dto.agentLimits = Object.keys(clean).length ? clean : null;
    }
  }

  async createPartner(dto: PartnerUpdate & { name: string }) {
    this.checkPartnerInput(dto);
    const business = await this.businesses.create({ name: dto.name, plan: 'partner' });
    try {
      const partner = await this.partners.save(
        this.partners.create({
          businessId: business.id,
          name: dto.name,
          contact: dto.contact ?? null,
          maxCustomers: dto.maxCustomers ?? 10,
          discountPct: dto.discountPct ?? 40,
          agentPrices: dto.agentPrices ?? null,
          allowedAgents: dto.allowedAgents ?? null,
          agentLimits: dto.agentLimits ?? null,
          isActive: dto.isActive ?? true,
        }),
      );
      const key = await this.issuePartnerKey(partner);
      this.record(AuditAction.WORKFORCE_PARTNER_CREATED, { partnerId: partner.id, name: partner.name });
      return { partner, apiKey: key };
    } catch (err) {
      await this.partners.delete({ businessId: business.id });
      await this.businesses.remove(business.id);
      throw err;
    }
  }

  async getPartner(id: string): Promise<WorkforcePartner> {
    const partner = await this.partners.findOne({ where: { id } });
    if (!partner) throw new NotFoundException('Partner not found');
    return partner;
  }

  async updatePartner(id: string, dto: PartnerUpdate) {
    const partner = await this.partners.findOne({ where: { id } });
    if (!partner) throw new NotFoundException('Partner not found');
    this.checkPartnerInput(dto);
    Object.assign(partner, dto);
    const saved = await this.partners.save(partner);
    this.record(AuditAction.WORKFORCE_PARTNER_UPDATED, { partnerId: id, changes: dto });
    return saved;
  }

  async newPartnerKey(id: string) {
    const partner = await this.partners.findOne({ where: { id } });
    if (!partner) throw new NotFoundException('Partner not found');
    // A new key replaces a leaked one, so the old keys stop working once the new one exists.
    const old = (await this.auth.findAll()).filter(k => k.businessId === partner.businessId && k.isActive);
    const key = await this.issuePartnerKey(partner);
    for (const k of old) await this.auth.revoke(k.id);
    return key;
  }

  /** A partner key reaches only the partner API (core routes): no agent features of its own. */
  private async issuePartnerKey(partner: WorkforcePartner) {
    const { apiKey, rawKey } = await this.auth.createApiKey({
      name: `Partner API - ${partner.name}`.slice(0, 100),
      role: ApiKeyRole.OPERATOR,
      businessId: partner.businessId,
      allowedFeatures: [],
    });
    return { id: apiKey.id, key: rawKey, keyPrefix: apiKey.keyPrefix };
  }

  /** The partner calling the partner API, from its key. */
  async partnerForKey(apiKey: ApiKey | undefined): Promise<WorkforcePartner> {
    const partner = apiKey?.businessId
      ? await this.partners.findOne({ where: { businessId: apiKey.businessId } })
      : null;
    if (!partner) throw new ForbiddenException('This API key is not a partner key');
    return partner;
  }

  private assertActive(partner: WorkforcePartner) {
    if (!partner.isActive) throw new ForbiddenException('Your partner account is paused. Contact the platform owner.');
  }

  private assertAgents(ids: string[]) {
    const unknown = ids.filter(id => !findAgent(id));
    if (unknown.length) throw new BadRequestException(`Unknown agent id: ${unknown.join(', ')}`);
  }

  /** What the partner pays per agent and plan — the partner's own price list. */
  async partnerPrices(partner: WorkforcePartner) {
    const catalog = await this.catalog();
    const agents = CATALOG_AGENTS.filter(a => !partner.allowedAgents || partner.allowedAgents.includes(a.id));
    return {
      plans: catalog.plans,
      agents: agents.map(a => {
        const monthly = wholesaleMonthly(catalog, a.id, partner);
        return {
          id: a.id,
          name: a.name,
          role: a.role,
          monthlyPrice: monthly,
          planPrices: catalog.plans.map(p => ({
            plan: p.label,
            days: p.days,
            price: periodPrice(monthly, p.days, catalog.plans),
          })),
          // Usage caps the platform owner set for your hires of this agent (enforced); none = no cap.
          limits: capsFor(catalog, a.id, partner, null),
        };
      }),
    };
  }

  async partnerOverview(partner: WorkforcePartner) {
    return {
      id: partner.id,
      name: partner.name,
      isActive: partner.isActive,
      maxCustomers: partner.maxCustomers,
      customerCount: await this.customers.count({ where: { partnerId: partner.id } }),
      walletBalance: (await this.wallet.getWallet(partner.businessId)).balancePaise / 100,
      // false = test mode: hires and renewals are free right now.
      billingEnabled: await this.billingEnabled(),
      ...(await this.partnerPrices(partner)),
    };
  }

  // ── partner customers ──

  async createCustomer(partner: WorkforcePartner, dto: { name: string; externalId?: string }) {
    this.assertActive(partner);
    if ((await this.customers.count({ where: { partnerId: partner.id } })) >= partner.maxCustomers) {
      throw new ForbiddenException(
        `Customer limit reached (${partner.maxCustomers}). Ask the platform owner to raise it.`,
      );
    }
    if (
      dto.externalId &&
      (await this.customers.findOne({ where: { partnerId: partner.id, externalId: dto.externalId } }))
    ) {
      throw new BadRequestException(`A customer with externalId "${dto.externalId}" already exists`);
    }
    // Business names are unique platform-wide; the partner's own name for the customer stays on the record.
    const business = await this.businesses.create({
      name: `${dto.name.slice(0, 60)} · ${randomUUID().slice(0, 8)}`,
      plan: 'partner-customer',
    });
    try {
      const customer = await this.customers.save(
        this.customers.create({
          businessId: business.id,
          partnerId: partner.id,
          name: dto.name,
          externalId: dto.externalId ?? null,
        }),
      );
      // Count again after the write: two adds racing past the check above cannot both stay.
      if ((await this.customers.count({ where: { partnerId: partner.id } })) > partner.maxCustomers) {
        await this.customers.delete({ businessId: customer.businessId });
        throw new ForbiddenException(`Customer limit reached (${partner.maxCustomers}). Try again.`);
      }
      return customer;
    } catch (err) {
      await this.businesses.remove(business.id);
      throw err;
    }
  }

  async customerOf(partner: WorkforcePartner, businessId: string) {
    const customer = await this.customers.findOne({ where: { businessId, partnerId: partner.id } });
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  /**
   * Deletes a customer and its business for good, refused while an agent runs for it. `before` runs after the
   * check, under the same lock as hiring, so no hire can start in between.
   */
  removeCustomer(partner: WorkforcePartner, businessId: string, before: () => Promise<void>): Promise<void> {
    return this.hireLock.run(businessId, async () => {
      await this.customerOf(partner, businessId);
      const endsAt = MoreThan(textDate(new Date()) as Date);
      if (await this.hires.exists({ where: { customerBusinessId: businessId, stoppedAt: IsNull(), endsAt } })) {
        throw new ConflictException('An agent still runs for this customer. Stop its hires first.');
      }
      await before();
      await this.businesses.remove(businessId);
      this.record(AuditAction.WORKFORCE_CUSTOMER_DELETED, { partnerId: partner.id, customerBusinessId: businessId });
    });
  }

  // ── hires ──

  view(h: WorkforceHire, names: Map<string, string>): HireView {
    const status: HireStatus = h.stoppedAt ? 'stopped' : h.endsAt.getTime() < Date.now() ? 'expired' : 'active';
    return {
      ...h,
      status,
      agentName: findAgent(h.agentId)?.name ?? h.agentId,
      customerName: names.get(h.customerBusinessId) ?? null,
    };
  }

  /** Display names: the partner's own name for its customers, else (super admin) the workspace name. */
  async customerNames(businessIds: string[], includeWorkspaces: boolean): Promise<Map<string, string>> {
    const ids = [...new Set(businessIds)];
    const names = new Map<string, string>();
    if (!ids.length) return names;
    for (const c of await this.customers.find({ where: { businessId: In(ids) } })) names.set(c.businessId, c.name);
    const missing = ids.filter(id => !names.has(id));
    if (includeWorkspaces && missing.length) {
      for (const b of await this.businesses.findByIds(missing)) names.set(b.id, b.name);
    }
    return names;
  }

  private async findHire(id: string, partner: WorkforcePartner | null) {
    const hire = await this.hires.findOne({ where: partner ? { id, partnerId: partner.id } : { id } });
    if (!hire) throw new NotFoundException('Hire not found');
    return hire;
  }

  /**
   * Hire an agent for a customer business. For a partner the wholesale price is taken from its wallet
   * together with saving the hire; if that fails, the key is removed and nothing was paid.
   */
  hire(input: HireInput, partner: WorkforcePartner | null): Promise<HireResult> {
    // One at a time per customer, or two requests both see "not running yet" and both pay.
    // shortcut: in-process lock, so it covers one server; use a database lock before running two.
    return this.hireLock.run(input.customerBusinessId, () => this.hireOne(input, partner));
  }

  private async hireOne(input: HireInput, partner: WorkforcePartner | null): Promise<HireResult> {
    const agent = findAgent(input.agentId);
    if (!agent) throw new BadRequestException(`Unknown agent id: ${input.agentId}`);
    const days = Math.round(input.days);
    if (!(days >= 1 && days <= MAX_DAYS)) throw new BadRequestException(`days must be 1 to ${MAX_DAYS}`);
    const limits = this.cleanLimits(input.limits);

    // A retry of a request that already went through: same hire back, nothing charged twice. The key was
    // shown on the first answer only, so a replay carries apiKey null.
    const replay = await this.replayOf(partner, input.requestId);
    if (replay) return replay;

    // One running hire per customer and agent; extend it with renew instead of paying twice.
    const running = await this.assertNotRunning(input.customerBusinessId, agent);

    const startsAt = new Date();
    const endsAt = addDays(startsAt, days);
    let customerName: string;
    let charge = 0;
    if (partner) {
      this.assertActive(partner);
      if (partner.allowedAgents && !partner.allowedAgents.includes(agent.id)) {
        throw new ForbiddenException(`You are not set up to sell ${agent.name}`);
      }
      customerName = (await this.customerOf(partner, input.customerBusinessId)).name;
      charge = await this.chargeFor(partner, agent.id, days, endsAt);
    } else {
      customerName = (await this.businesses.findOne(input.customerBusinessId)).name;
    }

    const { apiKey, rawKey } = await this.auth.createApiKey({
      name: `${agent.name} (${agent.role}) - ${customerName}`.slice(0, 100),
      role: ApiKeyRole.OPERATOR,
      businessId: input.customerBusinessId,
      allowedFeatures: agent.features,
      expiresAt: endsAt.toISOString(),
    });

    try {
      const saved = this.hires.create({
        id: apiKey.id,
        partnerId: partner?.id ?? null,
        customerBusinessId: input.customerBusinessId,
        agentId: agent.id,
        keyPrefix: apiKey.keyPrefix,
        days,
        price: partner ? 0 : Math.max(0, Math.round(input.price ?? 0)),
        setupFee: partner ? 0 : Math.max(0, Math.round(input.setupFee ?? 0)),
        wholesaleCharged: charge,
        startsAt,
        endsAt,
        stoppedAt: null,
        requestId: input.requestId ?? null,
        source: partner ? (input.source ?? 'purchase') : 'direct',
        limits,
      });
      const save = async (m: EntityManager) => void (await m.save(saved));
      if (partner && charge > 0) {
        await this.wallet.spend(
          partner.businessId,
          charge * 100,
          `${agent.name} for ${customerName}, ${days} days`,
          `workforce-hire:${apiKey.id}`,
          save,
        );
      } else await save(this.hires.manager);
      this.record(AuditAction.WORKFORCE_HIRE_CREATED, {
        hireId: saved.id,
        partnerId: saved.partnerId,
        customerBusinessId: saved.customerBusinessId,
        agentId: saved.agentId,
        days,
        charged: charge,
        source: saved.source,
      });
      const inTeam = agent.id === 'team' ? running.map(h => findAgent(h.agentId)?.name ?? h.agentId) : [];
      return {
        hire: this.view(saved, new Map([[input.customerBusinessId, customerName]])),
        apiKey: rawKey,
        ...(inTeam.length && {
          notice: `${inTeam.join(', ')} also runs for this customer as a separate hire. The full team includes it, so you can stop that hire.`,
        }),
      };
    } catch (err) {
      await this.auth.delete(apiKey.id).catch(() => undefined);
      // Two copies of the same request raced: the other one won, so answer with its hire.
      if (isUniqueConstraintError(err)) {
        const replayed = await this.replayOf(partner, input.requestId);
        if (replayed) return replayed;
      }
      throw err;
    }
  }

  /** Refuses an agent the customer has already, alone or in the full team. Answers with its other running hires. */
  private async assertNotRunning(customerBusinessId: string, agent: CatalogAgent): Promise<WorkforceHire[]> {
    const live = await this.hires.find({
      where: { customerBusinessId, stoppedAt: IsNull(), endsAt: MoreThan(textDate(new Date()) as Date) },
    });
    const same = live.find(h => h.agentId === agent.id);
    if (same) {
      throw new ConflictException({
        message: `${agent.name} is already active for this customer until ${same.endsAt.toISOString()}. Renew that hire instead.`,
        hireId: same.id,
      });
    }
    const team = live.find(h => h.agentId === 'team');
    if (team) {
      // Without hireId: a caller that renews that hire by itself would pay for the whole team.
      throw new ConflictException(
        `${agent.name} is part of the Full AI Team, which is active for this customer until ${team.endsAt.toISOString()}.`,
      );
    }
    return live;
  }

  /** A hire that ran out may come back only if the customer has not got the agent in another way since. */
  private async assertMayRunAgain(hire: WorkforceHire) {
    const agent = findAgent(hire.agentId);
    if (agent && hire.endsAt <= new Date()) await this.assertNotRunning(hire.customerBusinessId, agent);
  }

  private async replayOf(partner: WorkforcePartner | null, requestId: string | undefined) {
    if (!requestId) return null;
    const existing = await this.hires.findOne({ where: { partnerId: partner ? partner.id : IsNull(), requestId } });
    if (!existing) return null;
    const names = await this.customerNames([existing.customerBusinessId], !partner);
    return { hire: this.view(existing, names), apiKey: null, replayed: true as const };
  }

  /** A partner's own limits for a hire: small whole numbers with short names. The ones the server counts are enforced. */
  private cleanLimits(limits: Record<string, number> | undefined): Record<string, number> | null {
    if (!limits) return null;
    const entries = Object.entries(limits);
    if (entries.length > 20) throw new BadRequestException('At most 20 limits');
    for (const [k, v] of entries) {
      if (!/^[A-Za-z][\w-]{0,39}$/.test(k) || typeof v !== 'number' || !(v >= 0 && v <= 10_000_000)) {
        throw new BadRequestException(`Invalid limit "${k}": names are letters/digits, values 0 to 10,000,000`);
      }
    }
    return Object.fromEntries(entries.map(([k, v]) => [k, Math.round(v)]));
  }

  /** Extend by the hire's own length, from today if it already ran out. Partners pay again. */
  /** `days` = how long to extend (e.g. a yearly plan renewing a monthly hire); defaults to the hire's own length. */
  /** The partner changes its own limits for one hire (null or {} clears them); in force from the next search or call. */
  async setHireLimits(id: string, partner: WorkforcePartner | null, limits: Record<string, number> | null) {
    const hire = await this.findHire(id, partner);
    const clean = this.cleanLimits(limits ?? undefined);
    hire.limits = clean && Object.keys(clean).length ? clean : null;
    await this.hires.save(hire);
    this.record(AuditAction.WORKFORCE_HIRE_EDITED, { hireId: id, changes: { limits: hire.limits } });
    return { hireId: hire.id, limits: hire.limits ?? {} };
  }

  /** A new agent key for a running hire whose key was lost or leaked; the old key stops working. */
  async newHireKey(id: string, partner: WorkforcePartner | null) {
    const hire = await this.findHire(id, partner);
    if (hire.stoppedAt || hire.endsAt <= new Date())
      throw new BadRequestException('Only a running hire gets a new key');
    const { apiKey, rawKey } = await this.auth.reissueSecret(hire.id);
    await this.hires.update(hire.id, { keyPrefix: apiKey.keyPrefix });
    this.record(AuditAction.WORKFORCE_HIRE_EDITED, { hireId: hire.id, changes: { key: 'reissued' } });
    return { hireId: hire.id, apiKey: rawKey };
  }

  /** `requestId` (partners) = the caller's own id: the same id again returns the hire and adds and charges nothing. */
  async renew(id: string, partner: WorkforcePartner | null, days?: number, requestId?: string): Promise<RenewResult> {
    const hire = await this.findHire(id, partner);
    const extendBy = days === undefined ? hire.days : Math.round(days);
    if (!(extendBy >= 1 && extendBy <= MAX_DAYS)) throw new BadRequestException(`days must be 1 to ${MAX_DAYS}`);
    return this.hireLock.run(hire.customerBusinessId, () => this.renewOne(hire, partner, extendBy, requestId));
  }

  /** `seen` = the hire as the caller saw it: of two renewals at once, the second one sees it has moved. */
  private async renewOne(
    seen: WorkforceHire,
    partner: WorkforcePartner | null,
    extendBy: number,
    requestId?: string,
  ): Promise<RenewResult> {
    const hire = await this.hires.findOneByOrFail({ id: seen.id });
    const requested = requestId && `workforce-renew:${hire.id}:req:${requestId}`;
    if (requested && (await this.wallet.hasEntry(requested))) {
      return { ...this.view(hire, new Map()), replayed: true };
    }
    if (hire.stoppedAt) throw new BadRequestException(STOPPED);
    if (hire.endsAt.getTime() !== seen.endsAt.getTime()) throw new ConflictException(JUST_RENEWED);
    await this.assertMayRunAgain(hire);
    const endsAt = addDays(new Date(Math.max(Date.now(), hire.endsAt.getTime())), extendBy);
    // A revoked or deleted key cannot be brought back, so the renewal would be paid for nothing.
    const key = await this.auth.findOne(hire.id).catch((err: unknown) => {
      if (err instanceof NotFoundException) return null;
      throw err;
    });
    if (!key?.isActive) {
      throw new BadRequestException("This agent's key was revoked. Stop this hire and hire the agent again.");
    }
    let charge = 0;
    if (partner) {
      this.assertActive(partner);
      charge = await this.chargeFor(partner, hire.agentId, extendBy, endsAt);
    }
    const save = async (m: EntityManager) => {
      const wholesaleCharged = hire.wholesaleCharged + charge;
      const res = await m.update(WorkforceHire, { id: hire.id, stoppedAt: IsNull() }, { endsAt, wholesaleCharged });
      if (!res.affected) throw new BadRequestException(STOPPED);
    };
    // A key without a list opens everything, and one limited to pages keeps exactly those: neither gains features.
    const features = key.allowedFeatures;
    const missing =
      features && !pagesOf(features)
        ? (findAgent(hire.agentId)?.features ?? []).filter(f => !features.includes(f))
        : [];
    // The key is in another database, so it goes first: if saving fails, it gets its date back and nothing was paid.
    // The added features then stay on it until the old end date.
    await this.auth.update(hire.id, {
      expiresAt: endsAt.toISOString(),
      ...(features && missing.length ? { allowedFeatures: [...features, ...missing] } : {}),
    });
    try {
      // With a requestId a free renewal gets a ₹0 entry, which is what remembers the id.
      if (partner && (charge > 0 || requested)) {
        // From the current end date, so two renewals racing on the same hire collide on the unique reference.
        const reference = `workforce-renew:${hire.id}:${hire.endsAt.toISOString()}`;
        // Earlier versions charged first and refunded a failed renewal, which left its reference used up.
        const refunded = await this.wallet.hasEntry(`refund:${reference}`);
        await this.wallet.spend(
          partner.businessId,
          charge * 100,
          `Renew ${findAgent(hire.agentId)?.name ?? hire.agentId}, ${extendBy} days`,
          requested || (refunded ? `${reference}:2` : reference),
          save,
        );
      } else await save(this.hires.manager);
    } catch (err) {
      // Its date as it is now: another server may have renewed the hire meanwhile.
      const now = await this.hires.findOneBy({ id: hire.id });
      if (now) await this.auth.restoreExpiry(hire.id, now.endsAt);
      if (isUniqueConstraintError(err)) throw new ConflictException(JUST_RENEWED);
      throw err;
    }
    const saved = await this.hires.findOneByOrFail({ id: hire.id });
    this.record(AuditAction.WORKFORCE_HIRE_RENEWED, {
      hireId: hire.id,
      partnerId: hire.partnerId,
      endsAt,
      days: extendBy,
      charged: charge,
    });
    return this.view(saved, new Map());
  }

  /**
   * Super admin only: change the recorded price, the end date (the key follows the new date) or this hire's
   * own usage caps (null clears them, so the partner's or the price list's apply again).
   */
  async editHire(
    id: string,
    dto: { price?: number; endsAt?: string; limits?: Record<string, unknown> | null },
  ): Promise<HireView> {
    const hire = await this.findHire(id, null);
    if (dto.limits !== undefined) hire.adminLimits = cleanCaps(hire.agentId, dto.limits);
    if (dto.endsAt) {
      const endsAt = new Date(dto.endsAt);
      if (hire.stoppedAt) throw new BadRequestException('A stopped hire cannot be extended');
      if (endsAt > new Date()) await this.assertMayRunAgain(hire);
      await this.auth.update(hire.id, { expiresAt: endsAt.toISOString() });
      hire.endsAt = endsAt;
    }
    if (dto.price !== undefined) hire.price = Math.max(0, Math.round(dto.price));
    const saved = await this.hires.save(hire);
    this.record(AuditAction.WORKFORCE_HIRE_EDITED, { hireId: id, changes: dto });
    return this.view(saved, new Map());
  }

  /** Revoke the key for good. Unused days are not refunded. */
  async stop(id: string, partner: WorkforcePartner | null): Promise<HireView> {
    const hire = await this.findHire(id, partner);
    if (!hire.stoppedAt) {
      await this.auth.revoke(hire.id).catch(err => {
        // A key the admin already deleted is as stopped as it gets.
        if (!(err instanceof NotFoundException)) throw err;
      });
      hire.stoppedAt = new Date();
      await this.hires.save(hire);
      this.record(AuditAction.WORKFORCE_HIRE_STOPPED, { hireId: id, partnerId: hire.partnerId });
    }
    return this.view(hire, new Map());
  }
}
