import { Module, type Provider, type Type } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApiKey } from '../auth/entities/api-key.entity';
import { UserAccount } from '../auth/entities/user-account.entity';
import { BusinessModule } from '../business/business.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CommerceModule } from '../commerce/commerce.module';
import { ConversationModule } from '../conversation/conversation.module';
import { IntegrationModule } from '../integrations/integration.module';
import * as assist from './assist';
import * as catalog from './catalog';
import * as insights from './insights';
import * as listings from './listings';
import * as orders from './orders';
import * as pricing from './pricing';
import * as sync from './sync';
import * as team from './team';
import { DocumentExpiryService } from './document-expiry.service';
import { SellerAlert } from './entities/seller-alert.entity';
import { SellerChannel } from './entities/seller-channel.entity';
import { SellerConnection, SellerSyncState } from './entities/seller-connection.entity';
import { SellerDocument } from './entities/seller-document.entity';
import { SellerCall, SellerJob } from './entities/seller-job.entity';
import { SellerListing, SellerMapping } from './entities/seller-listing.entity';
import { SellerMember } from './entities/seller-member.entity';
import { SellerInvoiceCounter, SellerOrder } from './entities/seller-order.entity';
import { SellerPlatform } from './entities/seller-platform.entity';
import { SellerProduct } from './entities/seller-product.entity';
import { SellerProductVersion } from './entities/seller-product-version.entity';
import { SellerProfile } from './entities/seller-profile.entity';
import { SellerSettings } from './entities/seller-settings.entity';
import { SellerSku } from './entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from './entities/seller-warehouse.entity';
import { SellerDocumentsController } from './seller-documents.controller';
import { SellerDocumentsService } from './seller-documents.service';
import { SellerHubController } from './seller-hub.controller';
import { SellerHubService } from './seller-hub.service';
import { SellerProfileController } from './seller-profile.controller';
import { SellerProfileService } from './seller-profile.service';
import { SellerTickService } from './seller-tick.service';

const AREAS = [catalog, listings, pricing, orders, sync, assist, insights, team];

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [
        SellerAlert,
        SellerCall,
        SellerChannel,
        SellerConnection,
        SellerDocument,
        SellerInvoiceCounter,
        SellerJob,
        SellerListing,
        SellerMapping,
        SellerMember,
        SellerOrder,
        SellerPlatform,
        SellerProduct,
        SellerProductVersion,
        SellerProfile,
        SellerSettings,
        SellerSku,
        SellerSyncState,
        SellerWarehouse,
        SellerWarehouseStock,
      ],
      'data',
    ),
    TypeOrmModule.forFeature([ApiKey, UserAccount], 'main'), // the team
    BusinessModule,
    CatalogModule, // the WhatsApp catalog of a number
    CommerceModule, // the orders of the business's own Shopify store
    ConversationModule, // notifications in the dashboard
    IntegrationModule, // the email account that sends the alerts
  ],
  controllers: [
    SellerHubController,
    SellerProfileController,
    SellerDocumentsController,
    ...AREAS.flatMap((a): Type[] => a.controllers),
  ],
  providers: [
    SellerHubService,
    SellerProfileService,
    SellerDocumentsService,
    DocumentExpiryService,
    SellerTickService,
    ...AREAS.flatMap((a): Provider[] => a.providers),
  ],
})
export class SellerHubModule {}
