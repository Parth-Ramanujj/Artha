import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { ApplyPricesDto, PricingTableQueryDto, SavePricingDto } from './pricing.dto';
import { SellerPricesService } from './seller-prices.service';
import { SellerSettingsService } from './seller-settings.service';

@Controller('seller-hub/pricing')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerPricingController {
  constructor(
    private readonly settingsService: SellerSettingsService,
    private readonly prices: SellerPricesService,
  ) {}

  @Get('settings')
  @SellerRoute('pricing')
  @ApiOperation({ summary: 'The margins, taxes and price multiples the profit is calculated with' })
  async settings(@Seller() seller: SellerContext) {
    return this.settingsService.pricing(seller.businessId);
  }

  @Put('settings')
  @SellerRoute('pricing')
  @ApiOperation({ summary: 'Change the margins, taxes and price multiples; a field left out keeps its value' })
  async saveSettings(@Seller() seller: SellerContext, @Body() dto: SavePricingDto) {
    return this.settingsService.savePricing(seller.businessId, dto);
  }

  @Get('table')
  @SellerRoute('pricing')
  @ApiOperation({
    summary: 'Payout, profit, fees and a suggested price for each SKU on each marketplace, 50 SKUs a page',
  })
  async table(@Seller() seller: SellerContext, @Query() query: PricingTableQueryDto) {
    return this.prices.table(seller.businessId, query);
  }

  @Post('apply')
  @SellerRoute('pricing')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set the price of SKUs on single marketplaces; null goes back to the catalog price' })
  async apply(@Seller() seller: SellerContext, @Body() dto: ApplyPricesDto) {
    return this.prices.apply(seller.businessId, dto.items);
  }
}
