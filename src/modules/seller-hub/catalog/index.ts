import { SellerMediaController } from './seller-media.controller';
import { SellerProductsController } from './seller-products.controller';
import { SellerStockController } from './seller-stock.controller';
import { SellerCatalogReader } from './seller-catalog-reader.service';
import { SellerCatalogWriter } from './seller-catalog-writer.service';
import { SellerCopyService } from './seller-copy.service';
import { SellerPhotosService } from './seller-photos.service';
import { SellerProductFilesService } from './seller-product-files.service';
import { SellerProductsService } from './seller-products.service';
import { SellerStockService } from './seller-stock.service';
import { SellerWarehousesService } from './seller-warehouses.service';

export const controllers = [SellerMediaController, SellerProductsController, SellerStockController];
export const providers = [
  SellerCatalogReader,
  SellerCatalogWriter,
  SellerCopyService,
  SellerPhotosService,
  SellerProductFilesService,
  SellerProductsService,
  SellerStockService,
  SellerWarehousesService,
];
