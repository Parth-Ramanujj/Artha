import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentApiKey, RequireRole, RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../../auth/guards/business-scope.guard';
import { BusinessService } from '../../business/business.service';
import {
  ConnectMetaAdsDto,
  CreateAdCampaignDto,
  SetAdCampaignBudgetDto,
  SetAdCampaignStatusDto,
  UpdateMetaAdsSettingsDto,
} from '../dto/meta-ads.dto';
import { DATE_PRESETS, DatePreset, MetaAdsService } from '../meta-ads.service';

/**
 * Meta Ads (Facebook, Instagram, WhatsApp): connect an ad account, see results, start/pause, change budget
 * and create simple campaigns. Under social-automation so the same feature permission covers it.
 * Anything that spends money or changes the connection needs an ADMIN key.
 */
@ApiTags('meta-ads')
@Controller('social-automation')
@RequireActiveBusiness()
@RequireUnscopedKey()
export class MetaAdsController {
  constructor(
    private readonly ads: MetaAdsService,
    private readonly businessService: BusinessService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Get('ads/account')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Connected Meta ad account (the token is never returned)' })
  async account(@CurrentApiKey() apiKey: ApiKey) {
    return this.ads.status(await this.businessId(apiKey));
  }

  @Post('ads/account')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Connect (or replace) the Meta ad account' })
  async connect(@CurrentApiKey() apiKey: ApiKey, @Body() dto: ConnectMetaAdsDto) {
    return this.ads.connect(await this.businessId(apiKey), dto);
  }

  @Put('ads/account')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Choose the Facebook Page / Instagram account the ads run as' })
  async updateSettings(@CurrentApiKey() apiKey: ApiKey, @Body() dto: UpdateMetaAdsSettingsDto) {
    return this.ads.updateSettings(await this.businessId(apiKey), dto);
  }

  @Delete('ads/account')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Disconnect the Meta ad account (ads on Meta keep running)' })
  async disconnect(@CurrentApiKey() apiKey: ApiKey) {
    return this.ads.disconnect(await this.businessId(apiKey));
  }

  @Get('ads/pages')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Facebook Pages (with linked Instagram) the token can use' })
  async pages(@CurrentApiKey() apiKey: ApiKey) {
    return this.ads.pages(await this.businessId(apiKey));
  }

  @Get('ads/campaigns')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Campaigns with spend, reach, clicks, chats and leads' })
  async campaigns(@CurrentApiKey() apiKey: ApiKey, @Query('range') range?: string) {
    const preset = (range ?? 'last_7d') as DatePreset;
    if (!DATE_PRESETS.includes(preset))
      throw new BadRequestException(`range must be one of ${DATE_PRESETS.join(', ')}`);
    return this.ads.campaigns(await this.businessId(apiKey), preset);
  }

  @Post('ads/campaigns')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Create a campaign (created PAUSED; nothing is spent until you start it)' })
  async create(@CurrentApiKey() apiKey: ApiKey, @Body() dto: CreateAdCampaignDto) {
    return this.ads.createCampaign(await this.businessId(apiKey), dto);
  }

  @Put('ads/campaigns/:id/status')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Start (ACTIVE) or pause (PAUSED) a campaign' })
  async setStatus(@CurrentApiKey() apiKey: ApiKey, @Param('id') id: string, @Body() dto: SetAdCampaignStatusDto) {
    return this.ads.setStatus(await this.businessId(apiKey), id, dto);
  }

  @Put('ads/campaigns/:id/budget')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Change a campaign daily budget' })
  async setBudget(@CurrentApiKey() apiKey: ApiKey, @Param('id') id: string, @Body() dto: SetAdCampaignBudgetDto) {
    return this.ads.setBudget(await this.businessId(apiKey), id, dto);
  }

  @Get('ads/campaigns/:id/ads')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Ads in a campaign with Meta review status and rejection reasons' })
  async campaignAds(@CurrentApiKey() apiKey: ApiKey, @Param('id') id: string) {
    return this.ads.campaignAds(await this.businessId(apiKey), id);
  }

  @Get('ads/locations')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Search cities for ad targeting' })
  async locations(@CurrentApiKey() apiKey: ApiKey, @Query('q') q = '') {
    return this.ads.searchLocations(await this.businessId(apiKey), q);
  }
}
