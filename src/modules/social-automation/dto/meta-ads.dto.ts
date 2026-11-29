import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const DIGITS = /^\d{1,30}$/;

export const AD_GOALS = ['whatsapp', 'website'] as const;
export const AD_PLACEMENTS = ['automatic', 'facebook', 'instagram', 'facebook_instagram'] as const;
export const AD_GENDERS = ['all', 'male', 'female'] as const;
export const AD_SPECIAL_CATEGORIES = [
  'NONE',
  'FINANCIAL_PRODUCTS_SERVICES',
  'CREDIT',
  'EMPLOYMENT',
  'HOUSING',
] as const;
export const AD_WEBSITE_CTAS = ['LEARN_MORE', 'SIGN_UP', 'APPLY_NOW', 'CONTACT_US', 'GET_QUOTE'] as const;
// ~8 MB image once base64-encoded.
export const MAX_IMAGE_BASE64 = 11_200_000;

export class ConnectMetaAdsDto {
  @ApiProperty({ description: 'Ad account ID, with or without act_ (Ads Manager → account dropdown)' })
  @IsString()
  @Matches(/^(act_)?\d{5,30}$/, {
    message: 'Ad account ID looks wrong. It is a number like 1234567890 (act_ is optional).',
  })
  adAccountId: string;

  @ApiProperty({ description: 'System user access token with ads_management and ads_read' })
  @IsString()
  @Length(20, 2000, { message: 'Access token looks too short. Copy the whole token from Business Settings.' })
  accessToken: string;
}

export class UpdateMetaAdsSettingsDto {
  @ApiPropertyOptional({ description: 'Facebook Page ID the ads run as; empty clears it' })
  @IsOptional()
  @IsString()
  @Matches(/^(\d{1,30})?$/, { message: 'Page ID must be a number' })
  pageId?: string;

  @ApiPropertyOptional({ description: 'Instagram account ID the ads show as; empty clears it' })
  @IsOptional()
  @IsString()
  @Matches(/^(\d{1,30})?$/, { message: 'Instagram account ID must be a number' })
  instagramUserId?: string;
}

export class SetAdCampaignStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'PAUSED'] })
  @IsIn(['ACTIVE', 'PAUSED'])
  status: 'ACTIVE' | 'PAUSED';
}

export class SetAdCampaignBudgetDto {
  @ApiProperty({ description: 'New daily budget in the ad account currency, e.g. 500 for ₹500/day' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(10_000_000)
  dailyBudget: number;
}

export class AdCityDto {
  @ApiProperty({ description: 'Meta location key from the location search' })
  @IsString()
  @Matches(DIGITS)
  key: string;

  @ApiProperty()
  @IsString()
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional({ description: 'Radius around the city in km (Meta allows 17–80)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(17)
  @Max(80)
  radiusKm?: number;
}

export class CreateAdCampaignDto {
  @ApiProperty()
  @IsString()
  @Length(1, 200)
  name: string;

  @ApiProperty({ enum: AD_GOALS, description: 'whatsapp = chats on WhatsApp, website = visits to a link' })
  @IsIn(AD_GOALS)
  goal: (typeof AD_GOALS)[number];

  @ApiPropertyOptional({ description: 'Required when goal is website' })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'Website link must start with https://' })
  websiteUrl?: string;

  @ApiPropertyOptional({ enum: AD_WEBSITE_CTAS })
  @IsOptional()
  @IsIn(AD_WEBSITE_CTAS)
  callToAction?: (typeof AD_WEBSITE_CTAS)[number];

  @ApiProperty({ description: 'Daily budget in the ad account currency, e.g. 300 for ₹300/day' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(10_000_000)
  dailyBudget: number;

  @ApiPropertyOptional({ description: 'ISO date-time; empty starts as soon as you switch the ad on' })
  @IsOptional()
  @IsISO8601()
  startTime?: string;

  @ApiPropertyOptional({ description: 'ISO date-time; empty runs until you stop it' })
  @IsOptional()
  @IsISO8601()
  endTime?: string;

  @ApiPropertyOptional({ description: 'Two-letter country codes, used when no city is picked', default: ['IN'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @Matches(/^[A-Z]{2}$/, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ type: [AdCityDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AdCityDto)
  cities?: AdCityDto[];

  @ApiPropertyOptional({ default: 18 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(18)
  @Max(65)
  ageMin?: number;

  @ApiPropertyOptional({ default: 65 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(18)
  @Max(65)
  ageMax?: number;

  @ApiPropertyOptional({ enum: AD_GENDERS })
  @IsOptional()
  @IsIn(AD_GENDERS)
  gender?: (typeof AD_GENDERS)[number];

  @ApiPropertyOptional({ enum: AD_PLACEMENTS })
  @IsOptional()
  @IsIn(AD_PLACEMENTS)
  placements?: (typeof AD_PLACEMENTS)[number];

  @ApiPropertyOptional({
    enum: AD_SPECIAL_CATEGORIES,
    description: 'Insurance, loans, jobs and housing ads must declare it',
  })
  @IsOptional()
  @IsIn(AD_SPECIAL_CATEGORIES)
  specialAdCategory?: (typeof AD_SPECIAL_CATEGORIES)[number];

  @ApiProperty({ description: 'Main ad text' })
  @IsString()
  @Length(1, 2000)
  primaryText: string;

  @ApiProperty({ description: 'Short bold headline' })
  @IsString()
  @Length(1, 255)
  headline: string;

  @ApiPropertyOptional({ description: 'Image as base64 (no data: prefix), JPG or PNG up to 8 MB' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IMAGE_BASE64, { message: 'Image is too big. Use a JPG or PNG under 8 MB.' })
  @Matches(/^[A-Za-z0-9+/=\s]+$/, { message: 'Image data is not valid' })
  imageBase64?: string;

  @ApiPropertyOptional({ description: 'Or a public https image link' })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'Image link must start with https://' })
  imageUrl?: string;
}
