import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsInt,
  IsDateString,
  IsArray,
  IsObject,
  MaxLength,
  Min,
  Max,
  ValidateIf,
} from 'class-validator';
import { OptionalNotNull } from '../../../common/utils/optional-not-null';
import { ToStrictNumber } from '../../../common/utils/strict-boolean';
import { ConsentStatus } from '../entities/contact-consent.entity';

export class CreateScheduledMessageDto {
  @IsString()
  @MaxLength(36)
  sessionId: string;

  @IsString()
  @MaxLength(200)
  chatId: string;

  @IsString()
  @MaxLength(5000)
  content: string;

  /** Accepted so old clients are not refused, but not stored: a scheduled message is sent as plain text. */
  @IsOptional()
  @IsObject()
  messageOptions?: Record<string, unknown>;

  @IsDateString()
  scheduledAt: string;
}

export class CreateCampaignDto {
  @IsString()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @MaxLength(36)
  sessionId: string;

  @IsOptional()
  @IsString()
  @MaxLength(36)
  templateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  messageContent?: string;

  @IsOptional()
  @IsObject()
  messageOptions?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  ratePerMinute?: number;

  @IsOptional()
  @IsObject()
  targetFilters?: Record<string, unknown>;
}

export class UpdateCampaignDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(36)
  templateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  messageContent?: string;

  @IsOptional()
  @IsObject()
  messageOptions?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  ratePerMinute?: number;

  @IsOptional()
  @IsObject()
  targetFilters?: Record<string, unknown>;
}

export class AddCampaignRecipientsDto {
  /** Needed unless a segment is given. */
  @ValidateIf((o: AddCampaignRecipientsDto) => o.segmentId === undefined || o.chatIds !== undefined)
  @IsArray()
  @IsString({ each: true })
  chatIds?: string[];

  /** Adds everyone who is in this contact segment at this moment. */
  @OptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(36)
  segmentId?: string;

  /** Optional display name per chatId, same order; used for {{name}} in the message. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  names?: string[];
}

export class UpdateConsentDto {
  @IsEnum(ConsentStatus)
  status: ConsentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  source?: string;
}

export class ScheduleCampaignDto {
  @IsDateString()
  scheduledAt: string;
}

/** Paging of the list routes. Strings like "abc" are refused instead of reaching the database as NaN. */
export class ListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(20)
  status?: string;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  offset?: number;
}
