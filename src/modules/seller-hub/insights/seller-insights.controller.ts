import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { AlertsQueryDto, AnalyticsQueryDto, ReadAlertsDto, SaveAlertSettingsDto } from './insights.dto';
import { SellerAlertSenderService } from './seller-alert-sender.service';
import { SellerAlertsService } from './seller-alerts.service';
import { SellerAnalyticsService } from './seller-analytics.service';
import { SellerOverviewService } from './seller-overview.service';

@Controller('seller-hub/insights')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerInsightsController {
  constructor(
    private readonly overviews: SellerOverviewService,
    private readonly analyticsService: SellerAnalyticsService,
    private readonly alertsService: SellerAlertsService,
    private readonly sender: SellerAlertSenderService,
  ) {}

  @Get('overview')
  @SellerRoute('overview')
  @ApiOperation({ summary: 'What needs attention, only from the parts the role of the caller opens' })
  async overview(@Seller() seller: SellerContext) {
    return this.overviews.overview(seller);
  }

  @Get('analytics')
  @SellerRoute('payments')
  @ApiOperation({ summary: 'Sales, profit and returns of the last 7, 30 or 90 days in India' })
  async analytics(@Seller() seller: SellerContext, @Query() query: AnalyticsQueryDto) {
    return this.analyticsService.analytics(seller.businessId, query.days ?? 30);
  }

  @Get('alerts')
  @SellerRoute('overview')
  @ApiOperation({ summary: 'The alerts, newest first, 50 a page; a role gets only those of its own tabs' })
  async alerts(@Seller() seller: SellerContext, @Query() query: AlertsQueryDto) {
    return this.alertsService.list(seller.businessId, seller.role, query);
  }

  @Post('alerts/read')
  @SellerRoute('overview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark alerts as read; without ids: all of them' })
  async readAlerts(@Seller() seller: SellerContext, @Body() dto: ReadAlertsDto) {
    return this.alertsService.markRead(seller.businessId, seller.role, dto.ids);
  }

  @Get('alert-settings')
  @SellerRoute('connections')
  @ApiOperation({ summary: 'Where the alerts go besides the dashboard; tokens and secrets are only "there" or not' })
  async alertSettings(@Seller() seller: SellerContext) {
    return this.sender.get(seller.businessId);
  }

  @Put('alert-settings')
  @SellerRoute('connections')
  @ApiOperation({ summary: 'Send the alerts to Telegram, a webhook or an email address; null clears a field' })
  async saveAlertSettings(@Seller() seller: SellerContext, @Body() dto: SaveAlertSettingsDto) {
    return this.sender.save(seller.businessId, dto);
  }

  @Post('alert-settings/test')
  @SellerRoute('connections')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send one test message each way that is set up' })
  async testAlerts(@Seller() seller: SellerContext) {
    return this.sender.test(seller.businessId);
  }
}
