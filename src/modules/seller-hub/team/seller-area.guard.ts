import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RequireRole } from '../../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../../auth/guards/business-scope.guard';
import { BusinessService } from '../../business/business.service';
import { SellerMember } from '../entities/seller-member.entity';
import { ROLE_AREAS, type SellerArea, type SellerRole } from './seller-roles';

export const SELLER_AREA_KEY = 'sellerArea';

/** Who is calling, worked out once per request by SellerAreaGuard. */
export interface SellerContext {
  businessId: string;
  role: SellerRole;
  /** UserAccount.id of someone who logged in, otherwise ApiKey.id. */
  memberId: string;
  name: string;
  /** Of the whole server, working in the Default business. */
  isSuperAdmin: boolean;
}

/** A route of the Seller Hub: staff and up, whose role opens this area. */
export const SellerRoute = (area: SellerArea, role = ApiKeyRole.OPERATOR) =>
  applyDecorators(RequireRole(role), SetMetadata(SELLER_AREA_KEY, area));

/** On every controller of the Seller Hub, with @RequireUnscopedKey (global-route-fence-coverage.spec.ts looks for it). */
export const SellerHubArea = () =>
  applyDecorators(ApiTags('seller-hub'), RequireActiveBusiness(), UseGuards(SellerAreaGuard));

/** The caller: `@Seller() seller: SellerContext`. */
export const Seller = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): SellerContext =>
    ctx.switchToHttp().getRequest<{ seller: SellerContext }>().seller,
);

/**
 * The team roles of the Seller Hub, on top of the key's own permissions. On every controller of the module: a route
 * without an area is refused, and role-coverage.spec.ts fails for it.
 */
@Injectable()
export class SellerAreaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(SellerMember, 'data') private readonly members: Repository<SellerMember>,
    private readonly businesses: BusinessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const area = this.reflector.get<SellerArea | undefined>(SELLER_AREA_KEY, context.getHandler());
    const request = context.switchToHttp().getRequest<{ apiKey?: ApiKey; seller?: SellerContext }>();
    const key = request.apiKey;
    if (!area || !key) throw new ForbiddenException('This part of the Seller Hub is not open to you');

    const memberId = key.accountId ?? key.id;
    const role = key.businessId
      ? ((await this.members.findOneBy({ businessId: key.businessId, memberId }))?.role ?? 'owner')
      : 'owner'; // the super admin, in the Default business
    if (!ROLE_AREAS[role]?.includes(area))
      throw new ForbiddenException('Your role in the Seller Hub does not include this. Ask the owner of the business.');

    const isSuperAdmin = !key.businessId && key.role === ApiKeyRole.ADMIN;
    const businessId = key.businessId ?? (await this.businesses.getOrCreateDefaultBusiness()).id;
    request.seller = { businessId, role, memberId, name: key.name, isSuperAdmin };
    return true;
  }
}
