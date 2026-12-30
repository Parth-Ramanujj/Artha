import { SellerAlertSenderService } from './seller-alert-sender.service';
import { SellerAlertsService } from './seller-alerts.service';
import { SellerAnalyticsService } from './seller-analytics.service';
import { SellerInsightsController } from './seller-insights.controller';
import { SellerOverviewService } from './seller-overview.service';
import { SellerStockOutService } from './seller-stock-out.service';

export const controllers = [SellerInsightsController];
export const providers = [
  SellerAlertSenderService,
  SellerAlertsService,
  SellerAnalyticsService,
  SellerOverviewService,
  SellerStockOutService,
];
