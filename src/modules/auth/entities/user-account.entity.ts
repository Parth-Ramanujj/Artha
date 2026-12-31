import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { mainDateColumnType } from '../../../common/utils/column-types';
import { ApiKeyRole } from './api-key.entity';

/**
 * A person who logs in to the dashboard with a login ID and password. Accounts are created by the
 * super admin only (no self sign-up). A login issues a short-lived API key (`ApiKey.accountId`), so
 * every existing guard, role, business and feature rule applies to it unchanged.
 */
@Entity('user_accounts')
export class UserAccount {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Stored lowercased; unique across the whole server. */
  @Index('IDX_user_accounts_loginId', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  loginId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  /** `scrypt$N$r$p$salt$hash`, see password-hash.ts. Never returned by the API. */
  @Column({ type: 'varchar', length: 255, select: false })
  passwordHash: string;

  /** null = a platform (super admin side) account; otherwise the customer business it belongs to. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  businessId: string | null;

  @Column({ type: 'varchar', length: 20, default: ApiKeyRole.OPERATOR })
  role: ApiKeyRole;

  /** Copied to every session key; for business accounts always a list, so tenant rules are strict. */
  @Column({ type: 'simple-array', nullable: true })
  allowedFeatures: string[] | null;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @Column({ type: 'int', default: 0 })
  failedLogins: number;

  @Column({ type: mainDateColumnType(), nullable: true })
  lockedUntil: Date | null;

  @Column({ type: mainDateColumnType(), nullable: true })
  lastLoginAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
