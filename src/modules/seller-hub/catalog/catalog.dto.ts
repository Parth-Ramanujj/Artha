import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import { MAX_STOCK } from './seller-stock.service';
import { MAX_SKUS_OF_PRODUCT } from './seller-catalog-writer.service';

/** What a product can lack; each one is a filter of the list. */
export const PRODUCT_ISSUES = [
  'photo',
  'price',
  'mrp',
  'cost',
  'hsn',
  'gst',
  'weight',
  'ean',
  'category',
  'fssai',
  'stock',
] as const;
export type ProductIssue = (typeof PRODUCT_ISSUES)[number];

/** `fields` are checked one by one against the list at GET products/fields; money is in paise, null clears. */
const FIELDS = {
  type: 'object',
  additionalProperties: true,
  description: 'See GET products/fields; money in paise',
} as const;

export class ListProductsDto {
  @ApiPropertyOptional({ maxLength: 100, description: 'In the name, brand, category, SKU or EAN' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @ApiPropertyOptional({ enum: PRODUCT_ISSUES, description: 'Only products that lack this' })
  @IsOptional()
  @IsIn(PRODUCT_ISSUES)
  issue?: ProductIssue;

  @ApiPropertyOptional({ enum: ['active', 'archived'], default: 'active' })
  @IsOptional()
  @IsIn(['active', 'archived'])
  status?: 'active' | 'archived';

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20_000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class NewSkuDto {
  @ApiProperty({ maxLength: 80, description: 'Different for every SKU of the business; it can never be changed' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  sku: string;

  @ApiPropertyOptional(FIELDS)
  @IsOptional()
  @IsObject()
  fields?: Record<string, unknown>;
}

export class CreateProductDto {
  @ApiProperty(FIELDS)
  @IsObject()
  fields: Record<string, unknown>;

  @ApiProperty({ type: [NewSkuDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SKUS_OF_PRODUCT)
  @ValidateNested({ each: true })
  @Type(() => NewSkuDto)
  skus: NewSkuDto[];
}

export class SkuChangeDto {
  @ApiProperty()
  @IsUUID()
  id: string;

  @ApiProperty(FIELDS)
  @IsObject()
  fields: Record<string, unknown>;
}

/** What is left out stays as it is. */
export class SaveProductDto {
  @ApiPropertyOptional(FIELDS)
  @IsOptional()
  @IsObject()
  fields?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [SkuChangeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SKUS_OF_PRODUCT)
  @ArrayUnique((s: SkuChangeDto) => s?.id)
  @ValidateNested({ each: true })
  @Type(() => SkuChangeDto)
  skus?: SkuChangeDto[];

  @ApiPropertyOptional({ type: [NewSkuDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SKUS_OF_PRODUCT)
  @ValidateNested({ each: true })
  @Type(() => NewSkuDto)
  addSkus?: NewSkuDto[];

  @ApiPropertyOptional({ type: [String], description: 'SKU ids to delete; refused when an order has one' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SKUS_OF_PRODUCT)
  @IsUUID(undefined, { each: true })
  removeSkuIds?: string[];
}

export class ProductChangeDto {
  @ApiProperty()
  @IsUUID()
  productId: string;

  @ApiPropertyOptional(FIELDS)
  @IsOptional()
  @IsObject()
  fields?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [SkuChangeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SKUS_OF_PRODUCT)
  @ArrayUnique((s: SkuChangeDto) => s?.id)
  @ValidateNested({ each: true })
  @Type(() => SkuChangeDto)
  skus?: SkuChangeDto[];
}

export class BulkSaveDto {
  @ApiProperty({ enum: ['grid', 'ai'] })
  @IsIn(['grid', 'ai'])
  reason: 'grid' | 'ai';

  @ApiProperty({ type: [ProductChangeDto], description: 'At most 5,000 rows (SKUs) together' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ArrayUnique((p: ProductChangeDto) => p?.productId)
  @ValidateNested({ each: true })
  @Type(() => ProductChangeDto)
  products: ProductChangeDto[];
}

export class ImportOptionsDto {
  @ApiPropertyOptional({ default: false, description: 'Also make new products for SKUs that are not in the catalog' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  create?: boolean;
}

export class ImportProductsDto {
  @ApiProperty({
    maxLength: 20_000,
    description: 'JSON: for each column of the file the key of its field, or null, as the preview returns it',
  })
  @IsString()
  @MaxLength(20_000)
  columns: string;
}

export class PhotoLinkDto {
  @ApiProperty({ maxLength: 1000, description: 'https only' })
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'The photo link must start with https://' })
  @MaxLength(1000)
  url: string;
}

export class PhotoDto {
  @ApiProperty()
  @IsUUID()
  id: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200, description: 'What the photo shows' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  alt?: string | null;
}

export class SavePhotosDto {
  @ApiProperty({ type: [PhotoDto], description: 'Every photo of the product, in the new order' })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique((p: PhotoDto) => p?.id)
  @ValidateNested({ each: true })
  @Type(() => PhotoDto)
  images: PhotoDto[];
}

export class CopyProductsDto {
  @ApiProperty({ enum: ['shopify', 'whatsapp'] })
  @IsIn(['shopify', 'whatsapp'])
  from: 'shopify' | 'whatsapp';

  @ApiPropertyOptional({ description: 'For whatsapp: the number (session) that has the catalog' })
  @IsOptional()
  @IsUUID()
  sessionId?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'For shopify: also give products copied before the name, text and price they have in Shopify now, over what was edited here',
  })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  updateExisting?: boolean;
}

export class StockCountDto {
  @ApiProperty()
  @IsUUID()
  skuId: string;

  @ApiProperty({ minimum: 0, maximum: MAX_STOCK })
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(MAX_STOCK)
  qty: number;
}

export class SetStockDto {
  @ApiPropertyOptional({ type: String, nullable: true, description: 'null: the main warehouse' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string | null;

  @ApiProperty({ type: [StockCountDto], description: 'The pieces counted there' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => StockCountDto)
  counts: StockCountDto[];
}

export class SaveWarehouseDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true, description: '6 digits' })
  @IsOptional()
  @Matches(/^[1-9]\d{5}$/, { message: 'pincode must have 6 digits' })
  pincode?: string | null;
}
