import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { isUniqueConstraintError } from '../../../common/utils/unique-constraint.util';
import { AuditService } from '../../audit/audit.service';
import { ApiKey, ApiKeyRole } from '../../auth/entities/api-key.entity';
import { UserAccount } from '../../auth/entities/user-account.entity';
import { canUseFeature, pagesOf } from '../../auth/features';
import { SellerMember } from '../entities/seller-member.entity';
import { logSellerChange } from '../seller-change-log';
import type { SellerContext } from './seller-area.guard';
import type { SellerRole } from './seller-roles';

export interface TeamMember {
  id: string;
  /** A person with a login ID, or an API key. The keys a login makes for itself are not listed. */
  kind: 'login' | 'key';
  name: string;
  role: SellerRole;
  /** false: switched off, expired, or its permissions leave the Seller Hub out; then the role does nothing. */
  canOpen: boolean;
  lastUsedAt: Date | null;
  isMe: boolean;
}

/** Whether the permissions of a login or key reach the Seller Hub at all; its guard asks the same. */
function reachesHub(m: Pick<ApiKey, 'isActive' | 'role' | 'allowedFeatures'>): boolean {
  if (!m.isActive || m.role === ApiKeyRole.VIEWER) return false;
  return pagesOf(m.allowedFeatures)?.includes('/seller-hub') ?? canUseFeature(m.allowedFeatures ?? null, 'sellerHub');
}

/** Who works in the Seller Hub of a business, and as what. */
@Injectable()
export class SellerTeamService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    @InjectRepository(SellerMember, 'data') private readonly members: Repository<SellerMember>,
    @InjectRepository(UserAccount, 'main') private readonly accounts: Repository<UserAccount>,
    @InjectRepository(ApiKey, 'main') private readonly keys: Repository<ApiKey>,
    private readonly audit: AuditService,
  ) {}

  async list({ businessId, memberId }: Pick<SellerContext, 'businessId' | 'memberId'>): Promise<TeamMember[]> {
    const [accounts, keys, rows] = await Promise.all([
      this.accounts.find({ where: { businessId }, order: { name: 'ASC', id: 'ASC' } }),
      this.keys.find({ where: { businessId, accountId: IsNull() }, order: { name: 'ASC', id: 'ASC' } }),
      this.members.findBy({ businessId }),
    ]);
    const roles = new Map(rows.map(r => [r.memberId, r.role]));
    const common = ({ id, name }: { id: string; name: string }) => ({
      id,
      name,
      role: roles.get(id) ?? ('owner' as const),
      isMe: id === memberId,
    });
    return [
      ...accounts.map(a => ({
        ...common(a),
        kind: 'login' as const,
        canOpen: reachesHub(a),
        lastUsedAt: a.lastLoginAt,
      })),
      ...keys.map(k => ({
        ...common(k),
        kind: 'key' as const,
        canOpen: reachesHub(k) && !k.allowedSessions?.length && (!k.expiresAt || k.expiresAt > new Date()),
        lastUsedAt: k.lastUsedAt,
      })),
    ];
  }

  /** One after the other: two owners who demote each other at the same moment would leave the business without one. */
  setRole(seller: SellerContext, memberId: string, role: SellerRole): Promise<TeamMember> {
    const run = this.queue.then(() => this.change(seller, memberId, role));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async change(seller: SellerContext, memberId: string, role: SellerRole): Promise<TeamMember> {
    const { businessId } = seller;
    const team = await this.list(seller);
    const member = team.find(m => m.id === memberId);
    if (!member) throw new NotFoundException('Team member not found');
    // A platform key working in the Default business is an owner too, but not one of its members.
    const ownerFromOutside = !team.some(m => m.isMe);
    if (role !== 'owner' && !ownerFromOutside && !team.some(m => m !== member && m.role === 'owner' && m.canOpen))
      throw new BadRequestException('Keep at least one owner');

    const key = { businessId, memberId };
    if (!(await this.members.update(key, { role })).affected) {
      try {
        await this.members.insert({ ...key, role });
      } catch (err) {
        if (!isUniqueConstraintError(err)) throw err;
        await this.members.update(key, { role });
      }
    }
    logSellerChange(this.audit, { record: 'role', businessId, id: memberId }, { role: member.role }, { role });
    return { ...member, role };
  }
}
