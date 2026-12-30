import { SellerListingsController } from './seller-listings.controller';
import { SellerListingsService } from './seller-listings.service';
import { SellerMappingsService } from './seller-mappings.service';

export const controllers = [SellerListingsController];
export const providers = [SellerListingsService, SellerMappingsService];
