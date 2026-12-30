import { Body, Controller, Get, Header, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { SaveSellerProfileDto } from './dto/seller-profile.dto';
import { SellerProfileService } from './seller-profile.service';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from './team/seller-area.guard';

@Controller('seller-hub/profile')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerProfileController {
  constructor(private readonly profiles: SellerProfileService) {}

  @Get()
  @SellerRoute('papers')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get the business details (tax, bank, addresses); empty before the first save' })
  async profile(@Seller() seller: SellerContext) {
    return this.profiles.get(seller.businessId);
  }

  @Put()
  @SellerRoute('papers')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Save the business details; a field left out keeps its value, null clears it' })
  async saveProfile(@Seller() seller: SellerContext, @Body() dto: SaveSellerProfileDto) {
    return this.profiles.save(seller.businessId, dto);
  }
}
