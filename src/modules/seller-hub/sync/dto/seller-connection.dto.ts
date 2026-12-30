import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../../common/utils/strict-boolean';
import { JOB_STATUSES, JOB_TYPES, type JobStatus, type JobType } from '../../entities/seller-job.entity';

const FIELDS = { type: 'object', additionalProperties: { type: 'string' } } as const;
const MAX_BUFFER = 100_000;

export class CreateConnectionDto {
  @ApiProperty({ maxLength: 40, description: 'The marketplace' })
  @IsString()
  @MaxLength(40)
  platformId: string;

  @ApiProperty({ maxLength: 20, description: 'From GET adapters' })
  @IsString()
  @MaxLength(20)
  adapter: string;

  @ApiProperty({ maxLength: 80, description: "The seller's own name for this account" })
  @IsString()
  @MaxLength(80)
  @Matches(/\S/)
  label: string;

  /** Its fields and lengths are checked against the adapter. */
  @ApiPropertyOptional(FIELDS)
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ ...FIELDS, description: 'Saved encrypted and never sent back' })
  @IsOptional()
  @IsObject()
  secrets?: Record<string, unknown>;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_BUFFER, description: 'Pieces kept back from this marketplace' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(MAX_BUFFER)
  buffer?: number;
}

export class UpdateConnectionDto {
  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/\S/)
  label?: string;

  @ApiPropertyOptional({ ...FIELDS, description: 'A field left out keeps its value, an empty one clears it' })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ ...FIELDS, description: 'A field left out or empty keeps its value' })
  @IsOptional()
  @IsObject()
  secrets?: Record<string, unknown>;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_BUFFER })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(MAX_BUFFER)
  buffer?: number;

  @ApiPropertyOptional({ description: 'false: nothing is sent and no orders are read' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  isOn?: boolean;
}

export class ListCallsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  connectionId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;
}

export class ListJobsDto extends ListCallsDto {
  @ApiPropertyOptional({ enum: JOB_STATUSES })
  @IsOptional()
  @IsIn(JOB_STATUSES)
  status?: JobStatus;

  @ApiPropertyOptional({ enum: JOB_TYPES })
  @IsOptional()
  @IsIn(JOB_TYPES)
  type?: JobType;
}
