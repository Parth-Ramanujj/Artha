import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';

export class AlertsQueryDto {
  @ApiPropertyOptional({ description: 'true: only those nobody has read' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;
}

export class ReadAlertsDto {
  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'Left out: all of them' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  ids?: string[];
}

export const PERIODS = [7, 30, 90] as const;

export class AnalyticsQueryDto {
  @ApiPropertyOptional({ enum: PERIODS, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsIn(PERIODS)
  days?: (typeof PERIODS)[number];
}

/** An empty text clears a field, like null. */
const EmptyIsNull = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value));

/** A field left out keeps its value; null or an empty text clears it. */
export class SaveAlertSettingsDto {
  @ApiPropertyOptional({ type: String, nullable: true, description: 'The token from @BotFather; never sent back' })
  @IsOptional()
  @EmptyIsNull()
  @IsString()
  @Matches(/^\d{5,20}:[\w-]{20,100}$/, { message: 'This is not a Telegram bot token. Copy it from BotFather.' })
  telegramToken?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'A number, or @name of a channel' })
  @IsOptional()
  @EmptyIsNull()
  @IsString()
  @Matches(/^(-?\d{1,20}|@\w{4,40})$/, { message: 'A Telegram chat id is a number, or @ and the name of a channel' })
  telegramChatId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500, description: 'https only' })
  @IsOptional()
  @EmptyIsNull()
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'The webhook address must start with https://' })
  @MaxLength(500)
  webhookUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 200,
    description: 'Signs each call; never sent back',
  })
  @IsOptional()
  @EmptyIsNull()
  @IsString()
  @MaxLength(200)
  webhookSecret?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200, description: 'Gets the warnings and errors' })
  @IsOptional()
  @EmptyIsNull()
  @IsEmail()
  @MaxLength(200)
  alertEmail?: string | null;
}
