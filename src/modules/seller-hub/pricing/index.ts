import { SellerPricesService } from './seller-prices.service';
import { SellerPricingController } from './seller-pricing.controller';
import { SellerSettingsService } from './seller-settings.service';

export const controllers = [SellerPricingController];
export const providers = [SellerPricesService, SellerSettingsService];
