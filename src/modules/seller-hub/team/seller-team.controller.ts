import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from './seller-area.guard';
import { ROLE_AREAS } from './seller-roles';
import { SaveRoleDto } from './seller-team.dto';
import { SellerTeamService } from './seller-team.service';

@Controller('seller-hub/team')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerTeamController {
  constructor(private readonly team: SellerTeamService) {}

  @Get()
  @SellerRoute('team')
  @ApiOperation({ summary: 'The logins and API keys of the business with their role in the Seller Hub' })
  async list(@Seller() seller: SellerContext) {
    return { items: await this.team.list(seller) };
  }

  @Get('me')
  @SellerRoute('overview')
  @ApiOperation({ summary: 'My role and the parts of the Seller Hub it opens' })
  me(@Seller() { role }: SellerContext) {
    return { role, areas: ROLE_AREAS[role] };
  }

  @Put(':memberId')
  @SellerRoute('team')
  @ApiOperation({ summary: 'Give a login or an API key another role; the last owner stays' })
  async setRole(
    @Seller() seller: SellerContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() dto: SaveRoleDto,
  ) {
    return this.team.setRole(seller, memberId, dto.role);
  }
}
