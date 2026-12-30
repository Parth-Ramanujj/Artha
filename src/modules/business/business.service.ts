import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ModuleRef } from '@nestjs/core';
import { EventsGateway } from '../events/events.gateway';
import { EntityManager, In, IsNull, MoreThan, Not, ObjectLiteral, Raw, Repository } from 'typeorm';
import { Business } from './entities/business.entity';
import { BusinessMembership, BusinessRole } from './entities/business-membership.entity';
import { CreateBusinessDto } from './dto/create-business.dto';
import { UpdateBusinessDto } from './dto/update-business.dto';
import { AddMembershipDto, UpdateMembershipDto } from './dto/add-membership.dto';
import { WorkforceHire } from '../ai-workforce/entities/workforce-hire.entity';
import { createLogger } from '../../common/services/logger.service';
import { StorageService } from '../../common/storage/storage.service';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { UserAccount } from '../auth/entities/user-account.entity';
import { Session } from '../session/entities/session.entity';
import { sessionScopeVisible } from '../../common/security/session-scope';
import { Integration } from '../integrations/entities/integration.entity';
import { isGoogleType } from '../integrations/google/google-workspace.service';
import { decryptSecret } from '../integrations/google/google-token-crypto';
import { ERASED_TABLES } from './business-erasure';

@Injectable()
export class BusinessService implements OnModuleInit {
  private readonly logger = createLogger('BusinessService');

  constructor(
    @InjectRepository(Business, 'data')
    private readonly businessRepo: Repository<Business>,
    @InjectRepository(BusinessMembership, 'data')
    private readonly membershipRepo: Repository<BusinessMembership>,
    @InjectRepository(ApiKey, 'main')
    private readonly apiKeyRepo: Repository<ApiKey>,
    @InjectRepository(Session, 'data')
    private readonly sessionRepo: Repository<Session>,
    private readonly moduleRef?: ModuleRef,
  ) {}

  /** Close the live connections of keys that just lost access. Best-effort, as in AuthService. */
  private evictKeys(keyIds: string[]): void {
    try {
      const gateway = this.moduleRef?.get(EventsGateway, { strict: false });
      for (const id of keyIds) gateway?.evictApiKey(id, 'revoked');
    } catch (error) {
      this.logger.warn('Could not close live connections', { error: String(error) });
    }
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.getOrCreateDefaultBusiness();
    } catch (err) {
      this.logger.warn('Failed to ensure default business at startup', { error: (err as Error).message });
    }
  }

  async create(dto: CreateBusinessDto): Promise<Business> {
    const rawName = (dto.name || '').trim();
    if (!rawName) {
      throw new ConflictException('Business name is required');
    }

    let slug = dto.slug ? this.generateSlug(dto.slug) : this.generateSlug(rawName);
    if (!slug) {
      slug = `ws-${Date.now()}`;
    }

    const existing = await this.businessRepo.findOne({ where: [{ name: rawName }, { slug }] });
    if (existing) {
      throw new ConflictException(
        existing.name === rawName ? 'Business name already exists' : 'Business slug already exists',
      );
    }

    const business = this.businessRepo.create({
      name: rawName,
      slug,
      plan: dto.plan ?? 'free',
      settings: dto.settings ?? null,
    });
    const saved = await this.businessRepo.save(business);
    this.logger.log('Business created', { businessId: saved.id, name: saved.name });
    return saved;
  }

  async findAll(callerBusinessId?: string | null): Promise<Business[]> {
    if (callerBusinessId) {
      return this.businessRepo.find({ where: { id: callerBusinessId } });
    }
    return this.businessRepo.find({ order: { createdAt: 'DESC' } });
  }

  /** Only the listed businesses (missing ids are skipped). */
  findByIds(ids: string[]): Promise<Business[]> {
    return ids.length ? this.businessRepo.find({ where: { id: In(ids) } }) : Promise.resolve([]);
  }

  async findOne(id: string): Promise<Business> {
    const business = await this.businessRepo.findOne({ where: { id } });
    if (!business) throw new NotFoundException('Business not found');
    return business;
  }

  /** For texts that mention the business; null when it no longer exists. */
  async nameOf(id: string): Promise<string | null> {
    return (await this.businessRepo.findOne({ where: { id }, select: { id: true, name: true } }))?.name ?? null;
  }

  async findBySlug(slug: string): Promise<Business | null> {
    return this.businessRepo.findOne({ where: { slug } });
  }

  async update(id: string, dto: UpdateBusinessDto): Promise<Business> {
    const business = await this.findOne(id);
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      const clash = await this.businessRepo.findOne({ where: { name }, select: { id: true } });
      if (clash && clash.id !== id) throw new ConflictException('Business name already exists');
      business.name = name;
    }
    if (dto.slug !== undefined) {
      const cleanSlug = this.generateSlug(dto.slug);
      if (business.slug === 'default' && cleanSlug && cleanSlug !== 'default') {
        throw new ConflictException('The Default business keeps its slug');
      }
      if (cleanSlug) business.slug = cleanSlug;
    }
    if (dto.plan !== undefined) business.plan = dto.plan;
    const suspending = dto.isActive === false && business.isActive;
    if (dto.isActive !== undefined) business.isActive = dto.isActive;
    if (dto.settings !== undefined) business.settings = dto.settings;
    const saved = await this.businessRepo.save(business);
    if (suspending) {
      // Close its live connections at suspension (SEC-04); they may reconnect to read.
      const keys = await this.apiKeyRepo.find({ where: { businessId: id }, select: { id: true } });
      this.evictKeys(keys.map(k => k.id));
    }
    return saved;
  }

  /**
   * Erases the business's own data and its WhatsApp numbers, keeps money, legal and security records
   * (lists in business-erasure.ts, FUNC-02). Access is closed first and the business switched off, so if a
   * step fails the business stays deactivated, background jobs leave it out, and deleting again resumes.
   * Its Seller Hub files go before its rows: without the business, deleting again would not reach them.
   */
  async remove(id: string): Promise<void> {
    const business = await this.findOne(id);
    // The owner's own data lives here (FUNC-08).
    if (business.slug === 'default') throw new ConflictException('The Default business cannot be deleted');
    await this.assertNothingOpen(id);

    const keys = await this.apiKeyRepo.find({ where: { businessId: id }, select: { id: true } });
    await this.apiKeyRepo.update({ businessId: id }, { isActive: false });
    this.evictKeys(keys.map(k => k.id));
    // Login accounts live on the main connection, which the erase loop below does not reach.
    await this.apiKeyRepo.manager.delete(UserAccount, { businessId: id });
    if (business.isActive) await this.businessRepo.update({ id }, { isActive: false });

    // Revoke Google tokens best-effort before deleting integration rows.
    const integrations = await this.businessRepo.manager
      .find(Integration, { where: { businessId: id }, select: { id: true, type: true, config: true } })
      .catch(() => [] as Integration[]);
    for (const intg of integrations) {
      const refreshToken = intg.config?.refreshToken;
      if (isGoogleType(intg.type) && typeof refreshToken === 'string' && refreshToken) {
        try {
          const token = decryptSecret(refreshToken);
          await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            signal: AbortSignal.timeout(5000),
          });
        } catch {
          // Best-effort revocation; local deletion still proceeds.
        }
      }
    }

    // Each number goes the way "Delete number" goes: engine stopped, its rows and login files erased.
    const numbers = await this.sessionRepo.find({ where: { businessId: id }, select: { id: true } });
    if (numbers.length) {
      // Required at call time: the session module imports half the app, so a top-level import risks a cycle.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { SessionService } = require('../session/session.service') as typeof import('../session/session.service');
      const sessions = this.moduleRef?.get(SessionService, { strict: false });
      if (!sessions) throw new Error('Session service unavailable; the business was switched off, not deleted');
      for (const n of numbers) await sessions.delete(n.id);
    }

    await this.removeSellerFiles(id);

    const erased: Record<string, number> = {};
    await this.businessRepo.manager.transaction(async manager => {
      const campaigns = this.tableRepo(manager, 'campaigns');
      const recipients = this.tableRepo(manager, 'campaign_recipients');
      if (campaigns && recipients) {
        const ids = (await campaigns.find({ where: { businessId: id }, select: { id: true } })).map(
          c => (c as { id: string }).id,
        );
        for (let i = 0; i < ids.length; i += 500) {
          await recipients.delete({ campaignId: In(ids.slice(i, i + 500)) });
        }
      }
      for (const table of ERASED_TABLES) {
        const repo = this.tableRepo(manager, table);
        if (repo) erased[table] = (await repo.delete({ businessId: id })).affected ?? 0;
      }
      await manager.update(WorkforceHire, { customerBusinessId: id, stoppedAt: IsNull() }, { stoppedAt: new Date() });
      await manager.delete(Business, { id });
    });
    await this.removeSellerFiles(id); // an upload that finished meanwhile
    // Counts only: no names or phone numbers in the log.
    const counts = Object.fromEntries(Object.entries(erased).filter(([, n]) => n > 0));
    this.logger.log('Business deleted', { businessId: id, numbers: numbers.length, erased: counts });
  }

  /** The copies of its papers and its product photos. Library files stay in storage: an older gap. */
  private async removeSellerFiles(id: string): Promise<void> {
    const storage = this.moduleRef?.get(StorageService, { strict: false });
    if (!storage) return;
    // While S3 is down the storage looks only in the local folder, and would report the files as deleted.
    // A business without copies still goes: a failed sign-up removes its new business here.
    const { manager } = this.businessRepo;
    const hasCopies =
      (await this.tableRepo(manager, 'seller_documents')?.existsBy({ businessId: id, fileKey: Not(IsNull()) })) ||
      (await this.tableRepo(manager, 'seller_products')?.existsBy({
        businessId: id,
        images: Raw(column => `${column} LIKE '%"key":"%'`), // a photo by a link has "key":null
      }));
    if (hasCopies && storage.isRemote && !storage.isS3Available()) {
      throw new ServiceUnavailableException(
        'File storage is not reachable, so the business was switched off, not deleted. Try again later.',
      );
    }
    try {
      const files: string[] = [];
      for (const folder of ['seller-docs', 'seller-media'])
        for await (const file of storage.iterateFiles(`${folder}/${id}/`)) files.push(file);
      for (const file of files) await storage.deleteFile(file);
    } catch (err) {
      if (hasCopies) throw err;
      this.logger.warn('Could not look for the files of a deleted business', {
        businessId: id,
        error: String(err),
      });
    }
  }

  /** Money still in the wallet, or a partner whose customers still run its AI agents: settle first. */
  private async assertNothingOpen(id: string): Promise<void> {
    const manager = this.businessRepo.manager;
    const wallets = this.tableRepo(manager, 'wallets');
    const wallet = (await wallets?.findOne({ where: { businessId: id } })) as { balancePaise?: number } | null;
    if (wallet && Number(wallet.balancePaise) > 0) {
      const rupees = (Number(wallet.balancePaise) / 100).toFixed(2);
      throw new ConflictException(`The wallet still holds ₹${rupees}. Refund it or write it off first.`);
    }
    const partners = this.tableRepo(manager, 'workforce_partners');
    const partnerIds = ((await partners?.find({ where: { businessId: id }, select: { id: true } })) ?? []).map(
      p => (p as { id: string }).id,
    );
    if (partnerIds.length) {
      const running = await manager.count(WorkforceHire, {
        where: { partnerId: In(partnerIds), stoppedAt: IsNull(), endsAt: MoreThan(new Date()) },
      });
      if (running) {
        throw new ConflictException(
          `This partner still has ${running} running AI hire(s) for its customers. Stop them first.`,
        );
      }
    }
  }

  /** A table's repository by name, or undefined where the entity is not registered (narrow test databases). */
  private tableRepo(manager: EntityManager, table: string): Repository<ObjectLiteral> | undefined {
    const meta = manager.connection.entityMetadatas.find(m => m.tableName === table);
    return meta ? manager.getRepository(meta.target) : undefined;
  }

  async addMembership(businessId: string, dto: AddMembershipDto): Promise<BusinessMembership> {
    await this.findOne(businessId);

    const apiKey = await this.apiKeyRepo.findOne({ where: { id: dto.apiKeyId } });
    if (!apiKey) throw new NotFoundException('API key not found');
    // No check reads the member role, so an admin key would keep platform-wide rights as a "viewer" (SEC-06).
    if (apiKey.role === ApiKeyRole.ADMIN) {
      throw new BadRequestException(
        'A platform admin key cannot be a business member: it already reaches every business. Use an operator or viewer key.',
      );
    }

    const existingMembership = await this.membershipRepo.findOne({ where: { apiKeyId: dto.apiKeyId } });
    if (existingMembership) {
      if (existingMembership.businessId === businessId) {
        throw new ConflictException('API key is already a member of this business');
      }
      throw new ConflictException('API key already belongs to another business');
    }

    const membership = this.membershipRepo.create({
      businessId,
      apiKeyId: dto.apiKeyId,
      businessRole: dto.businessRole ?? BusinessRole.AGENT,
    });
    const saved = await this.membershipRepo.save(membership);

    if (!apiKey.businessId) {
      apiKey.businessId = businessId;
      await this.apiKeyRepo.save(apiKey);
    }

    this.logger.log('Membership added', {
      businessId,
      apiKeyId: dto.apiKeyId,
      role: saved.businessRole,
    });
    return saved;
  }

  async listMemberships(businessId: string): Promise<BusinessMembership[]> {
    await this.findOne(businessId);
    return this.membershipRepo.find({ where: { businessId }, order: { createdAt: 'ASC' } });
  }

  async updateMembership(
    businessId: string,
    membershipId: string,
    dto: UpdateMembershipDto,
  ): Promise<BusinessMembership> {
    const membership = await this.membershipRepo.findOne({ where: { id: membershipId, businessId } });
    if (!membership) throw new NotFoundException('Membership not found');
    membership.businessRole = dto.businessRole;
    return this.membershipRepo.save(membership);
  }

  async removeMembership(businessId: string, membershipId: string): Promise<void> {
    const membership = await this.membershipRepo.findOne({ where: { id: membershipId, businessId } });
    if (!membership) throw new NotFoundException('Membership not found');
    await this.membershipRepo.remove(membership);

    // Switch the key off but keep its business: no business would mean the owner's level (SEC-02).
    const apiKey = await this.apiKeyRepo.findOne({ where: { id: membership.apiKeyId } });
    if (apiKey && apiKey.businessId === businessId) {
      await this.apiKeyRepo.update({ id: apiKey.id }, { isActive: false });
      this.evictKeys([apiKey.id]);
    }

    this.logger.log('Membership removed', { businessId, membershipId });
  }

  async resolveBusinessForApiKey(apiKeyId: string): Promise<string | null> {
    const membership = await this.membershipRepo.findOne({ where: { apiKeyId } });
    return membership?.businessId ?? null;
  }

  assertBusinessAccess(callerBusinessId: string | null | undefined, targetBusinessId: string): void {
    if (!callerBusinessId) return;
    if (callerBusinessId !== targetBusinessId) {
      throw new ForbiddenException('Access denied to this business');
    }
  }

  async getOrCreateDefaultBusiness(): Promise<Business> {
    const existing = await this.businessRepo.findOne({ where: { slug: 'default' } });
    if (existing) return existing;
    return this.create({ name: 'Default', slug: 'default' });
  }

  /**
   * The API key guard only checks a session id in the URL. A route that takes one in the body calls this, so a
   * customer cannot send from another customer's WhatsApp number. Super admin keys may use any number.
   */
  async assertSessionUsable(
    apiKey: Pick<ApiKey, 'businessId' | 'allowedSessions'> | null | undefined,
    sessionId: string,
  ): Promise<void> {
    if (
      !sessionScopeVisible(apiKey?.allowedSessions, sessionId) ||
      (apiKey?.businessId && !(await this.ownsSession(apiKey.businessId, sessionId)))
    ) {
      throw new ForbiddenException('That WhatsApp number is not available to you');
    }
  }

  /**
   * The same check for a saved job, where only the business is known. The default business belongs to the super
   * admin, who may use any number.
   */
  async mayUseSession(businessId: string, sessionId: string): Promise<boolean> {
    return (
      (await this.ownsSession(businessId, sessionId)) || businessId === (await this.getOrCreateDefaultBusiness()).id
    );
  }

  /**
   * Deactivated businesses; background jobs leave them out (see notSuspended). A deleted business counts
   * too while its WhatsApp numbers remain, so its campaigns and other jobs stop with it (FUNC-02).
   */
  async suspendedIds(): Promise<string[]> {
    const inactive = await this.businessRepo.find({ where: { isActive: false }, select: { id: true } });
    const deleted = await this.sessionRepo
      .createQueryBuilder('s')
      .select('DISTINCT s.businessId', 'businessId')
      .leftJoin(Business, 'b', 'b.id = s.businessId')
      .where('s.businessId IS NOT NULL')
      .andWhere('b.id IS NULL')
      .getRawMany<{ businessId: string }>();
    return [...inactive.map(b => b.id), ...deleted.map(r => r.businessId)];
  }

  private async ownsSession(businessId: string, sessionId: string): Promise<boolean> {
    const session = await this.sessionRepo.findOne({
      where: { id: sessionId },
      select: { id: true, businessId: true },
    });
    if (!session) return false;
    return (session.businessId ?? (await this.getOrCreateDefaultBusiness()).id) === businessId;
  }

  private generateSlug(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 100);
  }
}
