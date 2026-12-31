import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { Repository } from 'typeorm';
import { AuthService } from '../auth.service';
import { ApiKey, ApiKeyRole } from '../entities/api-key.entity';
import { UserAccount } from '../entities/user-account.entity';
import { FEATURE_IDS } from '../features';
import { Business } from '../../business/entities/business.entity';
import { AuditService } from '../../audit/audit.service';
import { AuditAction } from '../../audit/entities/audit-log.entity';
import { isUniqueViolation } from '../../../common/utils/db-errors';
import { createLogger } from '../../../common/services/logger.service';
import { hashPassword, verifyPassword } from './password-hash';
import type { CreateAccountDto, UpdateAccountDto } from './account.dto';

/** A login stays valid this long; the dashboard then asks for the password again. */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MS = 15 * 60 * 1000;
const WRONG_LOGIN = 'Wrong login ID or password';

export type AccountView = Omit<UserAccount, 'passwordHash' | 'failedLogins'>;

export interface LoginResult {
  apiKey: string;
  expiresAt: Date;
  account: AccountView;
}

@Injectable()
export class AccountsService {
  private readonly logger = createLogger('AccountsService');
  /** Checked against when the login ID does not exist, so a wrong ID takes as long as a wrong password. */
  private dummyHash?: Promise<string>;

  constructor(
    @InjectRepository(UserAccount, 'main') private readonly accounts: Repository<UserAccount>,
    @InjectRepository(Business, 'data') private readonly businesses: Repository<Business>,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  // ── login ──

  async login(loginId: string, password: string, ipAddress?: string): Promise<LoginResult> {
    const account = await this.accounts.findOne({
      where: { loginId },
      select: { ...this.columns(), passwordHash: true, failedLogins: true },
    });
    this.dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
    const passwordOk = await verifyPassword(password, account?.passwordHash ?? (await this.dummyHash));
    const fail = (reason: string, message = WRONG_LOGIN): never => {
      void this.audit.logWarn(AuditAction.ACCOUNT_LOGIN_FAILED, {
        ipAddress,
        businessId: account?.businessId ?? undefined,
        metadata: { loginId, reason },
      });
      throw new UnauthorizedException(message);
    };

    if (!account) return fail('unknown_login_id');
    if (!account.isActive) return fail('disabled');
    if (account.lockedUntil && account.lockedUntil > new Date()) {
      return fail('locked', 'Too many wrong passwords. Try again in 15 minutes or ask your administrator');
    }
    if (!passwordOk) {
      const failed = account.failedLogins + 1;
      const locked = failed >= MAX_FAILED_LOGINS;
      await this.accounts.update(account.id, {
        failedLogins: locked ? 0 : failed,
        lockedUntil: locked ? new Date(Date.now() + LOCK_MS) : null,
      });
      return fail(locked ? 'wrong_password_locked' : 'wrong_password');
    }

    // Also refuses an account whose business was deleted or deactivated.
    const session = await this.auth.issueSessionKey(account, SESSION_TTL_MS);
    await this.accounts.update(account.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() });
    void this.audit.logInfo(AuditAction.ACCOUNT_LOGIN, {
      ipAddress,
      businessId: account.businessId ?? undefined,
      apiKeyId: session.apiKey.id,
      apiKeyName: session.apiKey.name,
      metadata: { accountId: account.id },
    });
    return { apiKey: session.rawKey, expiresAt: session.apiKey.expiresAt!, account: this.view(account) };
  }

  /** Ends the session of the calling key; a key that is not a login session is left alone. */
  async logout(key: ApiKey): Promise<void> {
    if (key.accountId) await this.auth.removeSessionKeys(key.accountId, { only: key.id });
  }

  async me(key: ApiKey): Promise<AccountView> {
    if (!key.accountId) throw new NotFoundException('This API key does not belong to a login account');
    return this.view(await this.get(key.accountId));
  }

  async changeOwnPassword(key: ApiKey, currentPassword: string, newPassword: string): Promise<void> {
    if (!key.accountId) throw new BadRequestException('Only a login account can change its password');
    const account = await this.accounts.findOne({
      where: { id: key.accountId },
      select: { id: true, loginId: true, businessId: true, passwordHash: true },
    });
    if (!account) throw new NotFoundException('Account not found');
    if (!(await verifyPassword(currentPassword, account.passwordHash))) {
      throw new BadRequestException('The current password is wrong');
    }
    this.checkPassword(newPassword, account.loginId);
    await this.accounts.update(account.id, { passwordHash: await hashPassword(newPassword) });
    // Other devices must log in again with the new password; this one stays logged in.
    await this.auth.removeSessionKeys(account.id, { except: key.id });
    void this.audit.logInfo(AuditAction.ACCOUNT_PASSWORD_CHANGED, {
      businessId: account.businessId ?? undefined,
      metadata: { accountId: account.id, by: 'self' },
    });
  }

  // ── super admin ──

  async list(businessId?: string): Promise<AccountView[]> {
    const rows = await this.accounts.find({
      where: businessId ? { businessId } : {},
      select: this.columns(),
      order: { createdAt: 'DESC' },
    });
    return rows.map(r => this.view(r));
  }

  async create(dto: CreateAccountDto): Promise<AccountView> {
    const role = dto.role ?? ApiKeyRole.OPERATOR;
    await this.checkScope(dto.businessId ?? null, role);
    this.checkPassword(dto.password, dto.loginId);
    const row = this.accounts.create({
      loginId: dto.loginId,
      name: dto.name,
      passwordHash: await hashPassword(dto.password),
      businessId: dto.businessId ?? null,
      role,
      allowedFeatures: this.features(dto.businessId ?? null, dto.allowedFeatures),
    });
    try {
      await this.accounts.insert(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('This login ID is already taken');
      throw err;
    }
    void this.audit.logInfo(AuditAction.ACCOUNT_CREATED, {
      businessId: row.businessId ?? undefined,
      metadata: { accountId: row.id, loginId: row.loginId, role },
    });
    this.logger.log('Login account created', { accountId: row.id, role });
    return this.view(await this.get(row.id));
  }

  async update(id: string, dto: UpdateAccountDto): Promise<AccountView> {
    const account = await this.get(id);
    const role = dto.role ?? account.role;
    if (dto.role !== undefined) await this.checkScope(account.businessId, role);
    const change: Partial<UserAccount> = {};
    if (dto.name !== undefined) change.name = dto.name;
    if (dto.role !== undefined) change.role = role;
    if (dto.allowedFeatures !== undefined)
      change.allowedFeatures = this.features(account.businessId, dto.allowedFeatures);
    if (dto.isActive !== undefined) change.isActive = dto.isActive;
    if (!Object.keys(change).length) return this.view(account);
    await this.accounts.update(id, change);
    // Sessions carry the old role and features, so anything but a rename logs the person out.
    if (Object.keys(change).some(k => k !== 'name')) await this.auth.removeSessionKeys(id);
    void this.audit.logInfo(AuditAction.ACCOUNT_UPDATED, {
      businessId: account.businessId ?? undefined,
      metadata: { accountId: id, changed: Object.keys(change) },
    });
    return this.view(await this.get(id));
  }

  /** Sets a new password, unlocks the account and logs it out everywhere. */
  async setPassword(id: string, password: string): Promise<void> {
    const account = await this.get(id);
    this.checkPassword(password, account.loginId);
    await this.accounts.update(id, { passwordHash: await hashPassword(password), failedLogins: 0, lockedUntil: null });
    await this.auth.removeSessionKeys(id);
    void this.audit.logInfo(AuditAction.ACCOUNT_PASSWORD_CHANGED, {
      businessId: account.businessId ?? undefined,
      metadata: { accountId: id, by: 'admin' },
    });
  }

  async remove(id: string): Promise<void> {
    const account = await this.get(id);
    await this.auth.removeSessionKeys(id);
    await this.accounts.delete(id);
    void this.audit.logInfo(AuditAction.ACCOUNT_DELETED, {
      businessId: account.businessId ?? undefined,
      metadata: { accountId: id, loginId: account.loginId },
    });
  }

  // ── helpers ──

  private async get(id: string): Promise<UserAccount> {
    const account = await this.accounts.findOne({ where: { id }, select: this.columns() });
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  /** Every column except the secret ones. */
  private columns() {
    return {
      id: true,
      loginId: true,
      name: true,
      businessId: true,
      role: true,
      allowedFeatures: true,
      isActive: true,
      lockedUntil: true,
      lastLoginAt: true,
      createdAt: true,
      updatedAt: true,
    } as const;
  }

  private view(account: UserAccount): AccountView {
    const { passwordHash: _hash, failedLogins: _failed, ...view } = account;
    return view;
  }

  /** Same rule as business API keys: admin is server-wide, so a business account never has it. */
  private async checkScope(businessId: string | null, role: ApiKeyRole): Promise<void> {
    if (!businessId) return;
    if (role === ApiKeyRole.ADMIN) throw new BadRequestException('A business account cannot have the admin role');
    const exists = await this.businesses.exists({ where: { id: businessId } });
    if (!exists) throw new BadRequestException('Business not found');
  }

  /** Business accounts always get a list (strict tenant rules); platform accounts reach everything. */
  private features(businessId: string | null, requested?: string[]): string[] | null {
    if (!businessId) return null;
    return requested ? [...new Set(requested)] : [...FEATURE_IDS];
  }

  private checkPassword(password: string, loginId: string): void {
    if (password.trim().toLowerCase() === loginId) {
      throw new BadRequestException('The password must not be the login ID');
    }
  }
}
