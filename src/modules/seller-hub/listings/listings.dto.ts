import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';
import { LISTING_STATUSES, type ListingStatus } from '../entities/seller-listing.entity';
import { LISTING_FIELDS } from './listing-fields';
import { MAX_HEADING } from './own-file';

export const MAX_COLUMNS = 300;
/** How many SKUs one request changes. */
const MAX_CHANGED = 5_000;
/** ₹1 crore: enough for any price, and it fits the column. */
const MAX_PAISE = 1_000_000_000;
export const LISTING_STATES = ['ready', 'problems', 'submitted', 'live', 'rejected'] as const;
/** `ready` and `problems` are both "draft": worked out from the rules each time, never saved. */
export type ListingState = (typeof LISTING_STATES)[number];

/** An emptied text becomes null, which clears the field. */
const Clean = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value));

/** An object of short texts: our word → the marketplace's word. */
function IsWordMap(maxEntries: number, maxWord: number) {
  return (target: object, propertyName: string): void =>
    registerDecorator({
      name: 'isWordMap',
      target: target.constructor,
      propertyName,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
          const words = Object.entries(value);
          return (
            words.length <= maxEntries &&
            words.every(
              ([own, theirs]) => own.length <= maxWord && typeof theirs === 'string' && theirs.length <= maxWord,
            )
          );
        },
        defaultMessage: () =>
          `${propertyName} must be pairs of texts: at most ${maxEntries}, each at most ${maxWord} characters`,
      },
    });
}

export class PreviewQueryDto {
  @ApiProperty({ pattern: '^[a-z0-9-]{2,40}$' })
  @Matches(/^[a-z0-9-]{2,40}$/)
  platformId: string;

  @ApiPropertyOptional({ maxLength: 100, description: 'In the SKU, the name, the title or the brand' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: LISTING_STATES })
  @IsOptional()
  @IsIn(LISTING_STATES)
  state?: ListingState;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number;
}

export class MatrixQueryDto extends PickType(PreviewQueryDto, ['search', 'page']) {}

/** What is left out stays; null or an empty text goes back to the catalog's. */
export class SaveListingDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 250 })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(250)
  title?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, description: 'Paise; never above the MRP' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PAISE)
  pricePaise?: number | null;

  @ApiPropertyOptional({ enum: LISTING_STATUSES })
  @IsOptional()
  @IsIn(LISTING_STATUSES)
  status?: ListingStatus;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500, description: 'Kept only for `rejected`' })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 80, description: 'ASIN, FSN, Etsy listing id' })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  channelListingId?: string | null;
}

export class SaveStatusDto {
  @ApiProperty({ pattern: '^[a-z0-9-]{2,40}$' })
  @Matches(/^[a-z0-9-]{2,40}$/)
  platformId: string;

  @ApiProperty({ type: [String], maxItems: MAX_CHANGED })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CHANGED)
  @IsUUID('all', { each: true })
  skuIds: string[];

  @ApiProperty({ enum: LISTING_STATUSES })
  @IsIn(LISTING_STATUSES)
  status: ListingStatus;
}

export class MappingColumnDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_HEADING, description: 'The heading as the marketplace writes it' })
  @IsString()
  @Matches(/\S/)
  @MaxLength(MAX_HEADING)
  name: string;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: LISTING_FIELDS.map(f => f.key),
    description: 'null: always `fixed`',
  })
  @IsIn([null, ...LISTING_FIELDS.map(f => f.key)])
  field: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500, description: 'Also where the field is empty' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  fixed?: string | null;

  @ApiProperty()
  @ToStrictBoolean()
  @IsBoolean()
  required: boolean;

  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' }, description: 'Our word → their word' })
  @IsWordMap(500, 200)
  values: Record<string, string>;
}

export class SaveMappingDto {
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' }, description: 'Our category → theirs' })
  @IsWordMap(2_000, 300)
  categories: Record<string, string>;

  @ApiProperty({ type: [MappingColumnDto], maxItems: MAX_COLUMNS, description: 'Empty: the standard columns' })
  @IsArray()
  @ArrayMaxSize(MAX_COLUMNS)
  @ValidateNested({ each: true })
  @Type(() => MappingColumnDto)
  columns: MappingColumnDto[];

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100, description: 'From the answer of `template`' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sheetName?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, maximum: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  headerRow?: number | null;
}

export class FileQueryDto {
  @ApiPropertyOptional({ enum: ['xlsx', 'csv'], default: 'xlsx' })
  @IsOptional()
  @IsIn(['xlsx', 'csv'])
  format?: 'xlsx' | 'csv';
}

export class ListingFileQueryDto extends FileQueryDto {
  @ApiPropertyOptional({ default: false, description: 'Also the SKUs that are live already, to change them there' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  live?: boolean;
}
