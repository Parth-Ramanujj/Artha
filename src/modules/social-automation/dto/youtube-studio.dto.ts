import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';

const httpsUrl = { protocols: ['https', 'http'], require_protocol: true };

/** Sent as multipart form fields (with an optional "file"), so numbers, booleans and tags arrive as strings. */
export class SplitVideoDto {
  @ApiProperty()
  @IsUUID()
  accountId: string;

  @ApiPropertyOptional({ description: 'Direct link to the video file, when no file is uploaded' })
  @IsUrl(httpsUrl)
  @MaxLength(2000)
  @IsOptional()
  sourceUrl?: string;

  @ApiProperty({ example: 'Paneer Tikka Recipe' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  @ApiPropertyOptional({ example: '{title} | Part {part}/{total}' })
  @IsString()
  @MaxLength(150)
  @IsOptional()
  titleTemplate?: string;

  @ApiPropertyOptional({ description: 'Description for every part; {title}, {part} and {total} are filled in' })
  @IsString()
  @MaxLength(4000)
  @IsOptional()
  description?: string;

  @ApiProperty({ example: 60, description: 'Length of each part in seconds' })
  @ToStrictNumber()
  @IsInt()
  @Min(15)
  @Max(3600)
  partSeconds: number;

  @ApiPropertyOptional({ description: 'Re-frame to 9:16 for Shorts (blurred background)' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  vertical?: boolean;

  @ApiPropertyOptional({ description: 'ISO time of the first part; empty saves drafts' })
  @IsDateString()
  @IsOptional()
  startAt?: string;

  @ApiPropertyOptional({ example: 24, description: 'Hours between parts' })
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(720)
  @IsOptional()
  everyHours?: number;

  @ApiPropertyOptional({ enum: ['public', 'unlisted', 'private'] })
  @IsIn(['public', 'unlisted', 'private'])
  @IsOptional()
  privacy?: 'public' | 'unlisted' | 'private';

  @ApiPropertyOptional({ description: 'Comma-separated tags' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map(t => t.trim())
          .filter(Boolean)
      : value,
  )
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  @IsOptional()
  tags?: string[];

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(64)
  @IsOptional()
  playlistId?: string;

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  madeForKids?: boolean;
}

export class BulkReplaceDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  find: string;

  @ApiProperty()
  @IsString()
  @MaxLength(1000)
  replace: string;

  @ApiPropertyOptional({ default: true })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  dryRun?: boolean;
}

export class AiMetadataDto {
  @ApiProperty({ description: 'What the video is about, key points, timestamps' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  notes: string;

  @ApiPropertyOptional({ example: 'Gujarati' })
  @IsString()
  @MaxLength(40)
  @IsOptional()
  language?: string;
}

export class ResolveChannelDto {
  @ApiProperty({ example: 'https://www.youtube.com/@somechannel' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  input: string;
}

export class ReplyCommentDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  text: string;
}
