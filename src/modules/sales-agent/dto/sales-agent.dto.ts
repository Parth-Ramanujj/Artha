import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { DISCOVER_CHOICES, type DiscoverChoice } from '../discovery.service';
import { WEB_PLATFORMS, type WebPlatform } from '../web-search';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  Matches,
  IsNumber,
  IsUUID,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';

/** Partial config update; nested objects are merged key by key and sanitised in the service. */
export class UpdateSalesAgentConfigDto {
  @ApiPropertyOptional() @IsOptional() @ToStrictBoolean() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @ToStrictBoolean() @IsBoolean() requireApproval?: boolean;
  /** Turning approval off (autopilot) must be confirmed by typing "autopilot". */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) confirm?: string;
  @ApiPropertyOptional() @IsOptional() @ToStrictBoolean() @IsBoolean() sendingPaused?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsObject() persona?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsObject() product?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsObject() icp?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsObject() whatsapp?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsObject() email?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsObject() schedule?: Record<string, unknown>;
}

export class PauseSendingDto {
  @ApiProperty() @ToStrictBoolean() @IsBoolean() paused: boolean;
}

export class DiscoverPlaceDto {
  @ApiProperty() @IsString() @MaxLength(200) name: string;
  @ApiProperty() @ToStrictNumber() @IsNumber() @Min(-90) @Max(90) lat: number;
  @ApiProperty() @ToStrictNumber() @IsNumber() @Min(-180) @Max(180) lng: number;
  @ApiProperty() @ToStrictNumber() @IsNumber() @Min(0.1) @Max(5000) radiusKm: number;
}

export class LookupDto {
  @ApiProperty({ example: 'grocery', description: 'What kind of business to find' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  query: string;
  @ApiProperty({ example: '380015', description: 'A 6-digit Indian pincode' })
  @Matches(/^[1-9]\d{5}$/, { message: 'pincode must be 6 digits' })
  pincode: string;
  @ApiPropertyOptional({ default: 5, description: 'How many businesses (up to 50)' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
  @ApiPropertyOptional({ enum: DISCOVER_CHOICES, default: 'osm', description: "'all' tries every source in turn" })
  @IsOptional()
  @IsIn(DISCOVER_CHOICES)
  source?: DiscoverChoice;
}

export class DiscoverDto {
  @ApiProperty({ example: 'insurance agent ahmedabad', description: 'What and where, in plain words (India only)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  query: string;
  @ApiPropertyOptional({ example: 'Ahmedabad', description: 'Place to use when the query names none' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;
  @ApiPropertyOptional({ default: 10, description: 'Up to 5000; big ones are slower' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(5000)
  radiusKm?: number;
  @ApiPropertyOptional({ enum: DISCOVER_CHOICES, default: 'osm', description: "'all' tries every source in turn" })
  @IsOptional()
  @IsIn(DISCOVER_CHOICES)
  source?: DiscoverChoice;
  @ApiPropertyOptional({ default: 300, description: 'Stop after this many new businesses' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(100_000)
  limit?: number;
  @ApiPropertyOptional({ description: 'Split the radius into cells and search each' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  grid?: boolean;
  @ApiPropertyOptional({ default: 5, description: 'Radius of one grid cell (km)' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  cellKm?: number;
  @ApiPropertyOptional({ description: 'Also search other words for the same kind of business' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  expand?: boolean;
  @ApiPropertyOptional({ description: 'Keep only businesses with a phone number; each one becomes a lead' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  phoneOnly?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Areas or pincodes to sweep; then the query needs no place' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  areas?: string[];
  @ApiPropertyOptional({ example: 'IN', description: 'ISO country code; default IN' })
  @IsOptional()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string;
  @ApiPropertyOptional({ type: () => [DiscoverPlaceDto], description: 'Picked regions to search (from /regions)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => DiscoverPlaceDto)
  places?: DiscoverPlaceDto[];
}

export class RegionsQueryDto {
  @ApiProperty({ example: 'IN' }) @Matches(/^[A-Za-z]{2}$/) country: string;
  @ApiPropertyOptional({ example: 'r1949080', description: 'A region id from an earlier call' })
  @IsOptional()
  @Matches(/^r\d{1,12}$/)
  parent?: string;
}

export class ProspectInputDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) companyName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) title?: string;
  @ApiPropertyOptional({ description: 'With country code' }) @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

export class AddProspectsDto {
  @ApiProperty({ type: [ProspectInputDto] })
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => ProspectInputDto)
  prospects: ProspectInputDto[];
}

export class EditOutboxDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(4000) body: string;
}

export class LeadIdsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  ids: string[];
}

export class SendNowDto extends LeadIdsDto {
  @ApiPropertyOptional({ description: 'For leads who can get normal text; others get the approved template' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  text?: string;
}

/** The approved Meta template first messages go out as; an empty name sends free text again. */
export class WhatsappTemplateDto {
  @ApiProperty({ example: 'insurance_intro', description: 'Template name as Meta shows it; empty to clear' })
  @IsString()
  @MaxLength(512)
  name: string;

  @ApiPropertyOptional({ example: 'en' }) @IsOptional() @IsString() @MaxLength(10) language?: string;

  @ApiPropertyOptional({ type: [String], description: 'Body values {{1}}, {{2}}…; "{{name}}" is the lead name' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  params?: string[];
}

export class ConversationReplyDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(4000) text: string;
}

export class ConversationStatusDto {
  @ApiProperty({ enum: ['open', 'needs_human', 'closed'] })
  @IsIn(['open', 'needs_human', 'closed'])
  status: 'open' | 'needs_human' | 'closed';
}

export class WebSearchDto {
  @ApiProperty({ example: 'dentist ahmedabad' }) @IsString() @IsNotEmpty() @MaxLength(200) query: string;
  @ApiPropertyOptional({ enum: WEB_PLATFORMS, default: 'web' })
  @IsOptional()
  @IsIn(WEB_PLATFORMS)
  platform?: WebPlatform;
  @ApiPropertyOptional({ default: 40 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(100) limit?: number;
  @ApiPropertyOptional({
    example: 'Bopal, Ahmedabad',
    description: 'Only hits that name this place (India only either way)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  place?: string;
}
