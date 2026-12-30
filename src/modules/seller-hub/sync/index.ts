import { SellerCallbackController } from './seller-callback.controller';
import { SellerConnectionsController } from './seller-connections.controller';
import { SellerConnectionsService } from './seller-connections.service';
import { SellerHttpService } from './seller-http.service';
import { SellerJobsService } from './seller-jobs.service';
import { SellerSyncService } from './seller-sync.service';

export const controllers = [SellerCallbackController, SellerConnectionsController];
export const providers = [SellerConnectionsService, SellerHttpService, SellerJobsService, SellerSyncService];
