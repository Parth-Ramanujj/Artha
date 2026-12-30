import { OrderDispatchService } from './order-dispatch.service';
import { SellerOrderDocumentsService } from './seller-order-documents.service';
import { SellerOrdersController } from './seller-orders.controller';
import { SellerOrdersService } from './seller-orders.service';
import { SellerSettlementsService } from './seller-settlements.service';
import { ShopifyOrdersService } from './shopify-orders.service';

export const controllers = [SellerOrdersController];
export const providers = [
  SellerOrdersService,
  SellerOrderDocumentsService,
  SellerSettlementsService,
  OrderDispatchService,
  ShopifyOrdersService,
];
