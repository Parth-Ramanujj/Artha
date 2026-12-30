import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { localDay } from '../growth/growth-rules';
import { CreatePlatformDto, SaveChannelDto, SavePlatformDto } from './dto/seller-hub.dto';
import { readiness } from './readiness';
import { SellerDocumentsService } from './seller-documents.service';
import { SellerHubService } from './seller-hub.service';
import { SellerProfileService } from './seller-profile.service';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from './team/seller-area.guard';

/** The board. The business details and the papers have their own controllers, so that a key can get one without the other. */
@Controller('seller-hub')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerHubController {
  constructor(
    private readonly service: SellerHubService,
    private readonly profiles: SellerProfileService,
    private readonly documentsService: SellerDocumentsService,
  ) {}

  @Get('platforms')
  @SellerRoute('overview')
  @ApiOperation({ summary: 'List the marketplaces: papers, fees and links (the super admin also gets hidden ones)' })
  async platforms(@Seller() seller: SellerContext) {
    return { items: await this.service.listPlatforms(seller.isSuperAdmin) };
  }

  // Not @OwnBusinessAdmin: the list belongs to the whole server, so only the super admin changes it.
  @Post('platforms')
  @SellerRoute('connections', ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Add a marketplace (super admin only)' })
  async createPlatform(@Body() dto: CreatePlatformDto) {
    return this.service.createPlatform(dto);
  }

  @Put('platforms/:id')
  @SellerRoute('connections', ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Change or hide a marketplace (super admin only)' })
  async updatePlatform(@Param('id') id: string, @Body() dto: SavePlatformDto) {
    return this.service.updatePlatform(id, dto);
  }

  @Get('channels')
  @SellerRoute('onboarding')
  @ApiOperation({ summary: "List the business's marketplace applications" })
  async channels(@Seller() seller: SellerContext) {
    return { items: await this.service.listChannels(seller.businessId) };
  }

  @Put('channels/:platformId')
  @SellerRoute('onboarding')
  @ApiOperation({ summary: "Save the business's application to a marketplace" })
  async saveChannel(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Body() dto: SaveChannelDto,
  ) {
    return this.service.saveChannel(seller.businessId, platformId, dto);
  }

  @Get('readiness')
  @SellerRoute('onboarding')
  @ApiOperation({ summary: 'For every marketplace: which papers are ready, missing, empty or expired' })
  async readiness(@Seller() seller: SellerContext) {
    const { businessId } = seller;
    const [platforms, profile, documents] = await Promise.all([
      this.service.listPlatforms(false),
      this.profiles.get(businessId),
      this.documentsService.list(businessId),
    ]);
    const today = localDay('Asia/Kolkata', new Date()).date;
    return {
      items: platforms.map(p => ({
        platformId: p.id,
        ...readiness(p.requirements, profile, documents.items, today),
      })),
    };
  }
}
