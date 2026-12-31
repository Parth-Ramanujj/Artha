import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';
import { SyncProvider, SyncStatus } from '../entities/sync-config.entity';

const trimIfString = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const SYNC_DATA_TYPES = ['contacts', 'conversations'] as const;
const SYNC_DIRECTIONS = ['push'] as const;

export class CreateSyncConfigDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(Object.values(SyncProvider))
  @MaxLength(30)
  provider: string;

  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsString()
  @IsIn(SYNC_DIRECTIONS)
  @MaxLength(20)
  direction?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  fieldMapping?: Record<string, string>;

  @IsOptional()
  @IsString()
  @IsIn(SYNC_DATA_TYPES)
  @MaxLength(30)
  dataType?: string;
}

export class UpdateSyncConfigDto {
  @IsOptional()
  @IsString()
  @IsIn(Object.values(SyncProvider))
  @MaxLength(30)
  provider?: string;

  @IsOptional()
  @IsString()
  @IsIn(SYNC_DATA_TYPES)
  @MaxLength(30)
  dataType?: string;

  @IsOptional()
  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @IsIn(SYNC_DIRECTIONS)
  @MaxLength(20)
  direction?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  fieldMapping?: Record<string, string>;

  @IsOptional()
  @IsString()
  @IsIn(Object.values(SyncStatus))
  @MaxLength(20)
  status?: string;

  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  enabled?: boolean;
}
