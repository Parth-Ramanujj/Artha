import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DRAFT_LANGUAGES, type DraftLanguage } from './draft-prompt';

export const PHOTO_STATES = ['ok', 'problems', 'none'] as const;
export type PhotoState = (typeof PHOTO_STATES)[number];
const ZIP_PRODUCTS = 200;

export class DraftDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  platformId: string;

  @ApiProperty({ enum: DRAFT_LANGUAGES })
  @IsIn(DRAFT_LANGUAGES)
  language: DraftLanguage;

  @ApiPropertyOptional({ maxLength: 1000, description: 'What the text should mention or how it should sound' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class PhotosQueryDto {
  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  platformId: string;

  @ApiPropertyOptional({ maxLength: 100, description: 'Part of a product name or SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: PHOTO_STATES })
  @IsOptional()
  @IsIn(PHOTO_STATES)
  state?: PhotoState;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: ZIP_PRODUCTS, default: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(ZIP_PRODUCTS)
  limit?: number;
}

export class PhotoZipQueryDto {
  @ApiProperty({ type: String, description: `Product ids separated by commas, at most ${ZIP_PRODUCTS}` })
  @Transform(({ value }) => [
    ...new Set(
      String(value ?? '')
        .split(',')
        .map(id => id.trim())
        .filter(Boolean),
    ),
  ])
  @ArrayMinSize(1, { message: 'Choose the products you want photos of.' })
  @ArrayMaxSize(ZIP_PRODUCTS, { message: `Choose at most ${ZIP_PRODUCTS} products for one zip.` })
  @IsUUID(undefined, { each: true })
  productIds: string[];
}
