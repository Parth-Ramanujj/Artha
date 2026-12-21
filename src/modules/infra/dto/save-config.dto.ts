import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsPort,
  IsString,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';

/**
 * Body for PUT /infra/config (saveConfig). Every section is optional: an absent section leaves the
 * stored keys for that section untouched, and within a section an absent field leaves its stored
 * key untouched — a partial payload only changes what it explicitly carries.
 *
 * Booleans use @ToStrictBoolean (and poolSize @ToStrictNumber) because the global ValidationPipe
 * runs with enableImplicitConversion: a form-encoded body delivers scalars as strings, and
 * class-transformer's implicit cast turns ANY non-empty string — including 'false' — into `true`
 * before @IsBoolean() ever runs. Without the strict transform, saving the Infrastructure form
 * URL-encoded would persist 'true' for every unchecked toggle. Only 'true'/'false'/real booleans
 * are accepted; any other spelling is rejected 400.
 */
const SYSTEM_FOLDER =
  /^(\/(etc|bin|sbin|usr|lib|lib64|proc|sys|dev|boot|root)(\/|$)|[a-z]:[\\/](windows|program files)([\\/]|$))/i;

/** A folder for app data: no ".." step out, and not a system folder (API-02). Empty means the default. */
function IsDataFolder() {
  return ValidateBy({
    name: 'isDataFolder',
    validator: {
      validate: (v: unknown) =>
        typeof v === 'string' && !/(^|[\\/])\.\.([\\/]|$)/.test(v) && !SYSTEM_FOLDER.test(v.trim()),
      defaultMessage: () => '$property must be a data folder, without ".." and not a system folder',
    },
  });
}

export class DatabaseConfigDto {
  @ApiProperty({ enum: ['sqlite', 'postgres'] })
  @IsIn(['sqlite', 'postgres'])
  type!: 'sqlite' | 'postgres';

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  builtIn?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  host?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((o: { port?: string }) => o.port !== '')
  @IsPort()
  port?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  username?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  password?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  database?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  schema?: string;

  @ApiPropertyOptional()
  @ToStrictNumber()
  @IsOptional()
  @IsInt()
  @Min(1)
  poolSize?: number;

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  sslEnabled?: boolean;

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  sslRejectUnauthorized?: boolean;
}

export class RedisConfigDto {
  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  builtIn?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  host?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((o: { port?: string }) => o.port !== '')
  @IsPort()
  port?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  password?: string;
}

export class QueueConfigDto {
  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class StorageConfigDto {
  @ApiProperty({ enum: ['local', 's3'] })
  @IsIn(['local', 's3'])
  type!: 'local' | 's3';

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  builtIn?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsDataFolder()
  localPath?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  s3Bucket?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  s3Region?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  s3AccessKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  s3SecretKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  s3Endpoint?: string;
}

export class EngineConfigDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsOptional()
  @IsBoolean()
  headless?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsDataFolder()
  sessionDataPath?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  browserArgs?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloudApiAccessToken?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloudApiPhoneNumberId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloudApiWabaId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloudApiAppSecret?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloudApiVerifyToken?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cloudApiGraphVersion?: string;
}

export class SaveConfigDto {
  @ApiPropertyOptional({ type: () => DatabaseConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DatabaseConfigDto)
  database?: DatabaseConfigDto;

  @ApiPropertyOptional({ type: () => RedisConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RedisConfigDto)
  redis?: RedisConfigDto;

  @ApiPropertyOptional({ type: () => QueueConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => QueueConfigDto)
  queue?: QueueConfigDto;

  @ApiPropertyOptional({ type: () => StorageConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StorageConfigDto)
  storage?: StorageConfigDto;

  @ApiPropertyOptional({ type: () => EngineConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EngineConfigDto)
  engine?: EngineConfigDto;
}
