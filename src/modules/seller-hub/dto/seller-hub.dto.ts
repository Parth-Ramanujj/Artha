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
  IsISO8601,
  IsNotIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import { OWN_SALES } from '../orders/order-rules';
import {
  CAPABILITIES,
  CHANNEL_STATUSES,
  CHECKLIST_STEPS,
  PLATFORM_CATEGORIES,
  PLATFORM_MODES,
  REQUIREMENT_KEYS,
  type Capability,
  type ChannelStatus,
  type ChecklistStep,
  type PlatformCategory,
  type PlatformMode,
  type RequirementKey,
} from '../seller-platforms';
import { ASPECTS, FEE_KINDS, ZONES, type Aspect, type FeeKind, type Zone } from '../seller-rules';

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** https only: the dashboard puts these links in an href. */
const HTTPS = { protocols: ['https'], require_protocol: true };

export class RequirementDto {
  @ApiProperty({ enum: REQUIREMENT_KEYS })
  @IsIn(REQUIREMENT_KEYS)
  key: RequirementKey;

  @ApiProperty({ enum: ['must', 'if'] })
  @IsIn(['must', 'if'])
  need: 'must' | 'if';

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

/** One line of a price list; a limit that is null or left out does not limit. */
export class FeeRuleDto {
  @ApiProperty({ enum: FEE_KINDS })
  @IsIn(FEE_KINDS)
  kind: FeeKind;

  @ApiProperty({ minimum: 0, description: 'Percent for referral and collection, paise for the others' })
  @ToStrictNumber()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100_000_000)
  value: number;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'For a price from this, in paise' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  minPaise?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'For a price below this, in paise' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  maxPaise?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'For a weight from this' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  minGrams?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'For a weight below this' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  maxGrams?: number | null;

  @ApiPropertyOptional({ enum: ZONES, nullable: true })
  @IsOptional()
  @IsIn(ZONES)
  zone?: Zone | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

export class ListingRulesDto {
  @ApiPropertyOptional({ minimum: 10, maximum: 250 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(10)
  @Max(250)
  titleMax?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(10_000)
  descriptionMax?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 20 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(20)
  bulletsMax?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  hsnRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  gstRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  weightRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  eanRequired?: boolean;

  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  @Matches(/\S/, { each: true })
  bannedWords?: string[];
}

export class ImageRulesDto {
  @ApiPropertyOptional({ minimum: 0, maximum: 30 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(30)
  minPhotos?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  maxPhotos?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 5000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5000)
  minPx?: number;

  @ApiPropertyOptional({ minimum: 10, maximum: 51_200 })
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(51_200)
  maxKb?: number;

  @ApiPropertyOptional({ enum: ASPECTS, nullable: true })
  @IsOptional()
  @IsIn(ASPECTS)
  aspect?: Aspect | null;

  @ApiPropertyOptional()
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  whiteMain?: boolean;
}

export class SavePlatformDto {
  @ApiProperty({ minLength: 1, maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Matches(/\S/)
  name: string;

  @ApiProperty({ enum: PLATFORM_CATEGORIES })
  @IsIn(PLATFORM_CATEGORIES)
  category: PlatformCategory;

  @ApiProperty()
  @ToStrictBoolean()
  @IsBoolean()
  needsApproval: boolean;

  @ApiProperty({ enum: PLATFORM_MODES, isArray: true, description: 'The first one is the main way' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(PLATFORM_MODES, { each: true })
  modes: PlatformMode[];

  @ApiProperty({ enum: CAPABILITIES, isArray: true, maxItems: 5 })
  @IsArray()
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsIn(CAPABILITIES, { each: true })
  capabilities: Capability[];

  @ApiProperty({ maxLength: 1000 })
  @IsString()
  @MaxLength(1000)
  apiNote: string;

  @ApiProperty({ type: [RequirementDto], maxItems: 30 })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => RequirementDto)
  requirements: RequirementDto[];

  @ApiProperty({ maxLength: 3000 })
  @IsString()
  @MaxLength(3000)
  feeNotes: string;

  @ApiProperty({ type: [FeeRuleDto], maxItems: 200 })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => FeeRuleDto)
  feeRules: FeeRuleDto[];

  @ApiProperty({ minimum: 0, maximum: 100, description: 'GST the marketplace adds to its own fees, in percent' })
  @ToStrictNumber()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  gstOnFeesPct: number;

  @ApiProperty({ type: ListingRulesDto, description: 'Only what differs from the usual limits' })
  @IsObject()
  @ValidateNested()
  @Type(() => ListingRulesDto)
  listingRules: ListingRulesDto;

  @ApiProperty({ type: ImageRulesDto, description: 'Only what differs from the usual limits' })
  @IsObject()
  @ValidateNested()
  @Type(() => ImageRulesDto)
  imageRules: ImageRulesDto;

  @ApiProperty({ minimum: 1, maximum: 720, description: 'Hours from the order to the courier' })
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(720)
  dispatchSlaHours: number;

  @ApiProperty({ type: String, nullable: true, maxLength: 500 })
  @ValidateIf((v: SavePlatformDto) => v.signupUrl !== null)
  @IsUrl(HTTPS)
  @MaxLength(500)
  signupUrl: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: 500 })
  @ValidateIf((v: SavePlatformDto) => v.panelUrl !== null)
  @IsUrl(HTTPS)
  @MaxLength(500)
  panelUrl: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: 500 })
  @ValidateIf((v: SavePlatformDto) => v.feeSourceUrl !== null)
  @IsUrl(HTTPS)
  @MaxLength(500)
  feeSourceUrl: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: 500 })
  @ValidateIf((v: SavePlatformDto) => v.docsSourceUrl !== null)
  @IsUrl(HTTPS)
  @MaxLength(500)
  docsSourceUrl: string | null;

  @ApiProperty({ description: 'Day the entry was last checked, YYYY-MM-DD' })
  @Matches(DAY)
  @IsISO8601({ strict: true })
  lastVerifiedAt: string;

  @ApiProperty({ description: 'false hides the marketplace from customers' })
  @ToStrictBoolean()
  @IsBoolean()
  isActive: boolean;
}

export class CreatePlatformDto extends SavePlatformDto {
  @ApiProperty({ pattern: '^[a-z0-9-]{2,40}$' })
  @Matches(/^[a-z0-9-]{2,40}$/)
  @IsNotIn(OWN_SALES) // the orders without a marketplace have these ids
  id: string;
}

export class SaveChannelDto {
  @ApiPropertyOptional({ enum: CHANNEL_STATUSES })
  @ValidateIf((v: SaveChannelDto) => v.status !== undefined) // not IsOptional: the column holds no null
  @IsIn(CHANNEL_STATUSES)
  status?: ChannelStatus;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'YYYY-MM-DD; null clears it' })
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  appliedOn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  sellerId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  contact?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'Its own seller panel, https only',
  })
  @IsOptional()
  @IsUrl(HTTPS)
  @MaxLength(500)
  panelUrl?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @ApiPropertyOptional({ enum: CHECKLIST_STEPS, isArray: true, description: 'The steps that are done' })
  @ValidateIf((v: SaveChannelDto) => v.doneSteps !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsIn(CHECKLIST_STEPS, { each: true })
  doneSteps?: ChecklistStep[];
}
