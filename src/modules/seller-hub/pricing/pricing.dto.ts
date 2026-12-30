import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import { ZONES, type Zone } from '../seller-rules';

const PERCENT = { maxDecimalPlaces: 3 };

/** A field left out keeps its value. */
export class SavePricingDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 90, description: 'Percent of the price without GST' })
  @IsOptional()
  @ToStrictNumber()
  @IsNumber(PERCENT)
  @Min(0)
  @Max(90)
  targetMarginPct?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 90 })
  @IsOptional()
  @ToStrictNumber()
  @IsNumber(PERCENT)
  @Min(0)
  @Max(90)
  minMarginPct?: number;

  @ApiPropertyOptional({ description: 'Suggested prices end in 9' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  roundTo9?: boolean;

  @ApiPropertyOptional({ enum: ZONES })
  @IsOptional()
  @IsIn(ZONES)
  zone?: Zone;

  @ApiPropertyOptional({ minimum: 0, maximum: 10 })
  @IsOptional()
  @ToStrictNumber()
  @IsNumber(PERCENT)
  @Min(0)
  @Max(10)
  tcsPct?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10 })
  @IsOptional()
  @ToStrictNumber()
  @IsNumber(PERCENT)
  @Min(0)
  @Max(10)
  tdsPct?: number;

  @ApiPropertyOptional({ description: 'The business gets the GST on fees back as input credit' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  claimFeeGst?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 1_000_000 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  tolerancePaise?: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'number', minimum: 0.1, maximum: 10 },
    description: 'Marketplace id: its price as a multiple of the catalog price. Replaces the whole list.',
  })
  @IsOptional()
  @IsObject()
  multipliers?: Record<string, number>;
}

export class PricingTableQueryDto {
  @ApiPropertyOptional({ description: 'Marketplace ids separated by commas; left out: all' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @Matches(/^[a-z0-9-]+(,[a-z0-9-]+)*$/, { message: 'platformIds is a list of marketplace ids separated by commas' })
  platformIds?: string;

  @ApiPropertyOptional({ description: 'Part of the SKU or the product name' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

export class ApplyPriceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  skuId: string;

  @ApiProperty()
  @IsString()
  @MaxLength(40)
  platformId: string;

  @ApiProperty({ type: Number, nullable: true, minimum: 100, description: 'With GST; null: the catalog price again' })
  @ValidateIf((v: ApplyPriceDto) => v.pricePaise !== null) // not IsOptional: a forgotten price must not clear one
  @IsInt()
  @Min(100)
  @Max(1_000_000_000)
  pricePaise: number | null;
}

export class ApplyPricesDto {
  @ApiProperty({ type: [ApplyPriceDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ApplyPriceDto)
  items: ApplyPriceDto[];
}
