import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { SELLER_ROLES, type SellerRole } from './seller-roles';

export class SaveRoleDto {
  @ApiProperty({ enum: SELLER_ROLES })
  @IsIn(SELLER_ROLES)
  role: SellerRole;
}
