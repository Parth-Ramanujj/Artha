import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ApiKeyRole } from '../entities/api-key.entity';
import { FEATURE_IDS } from '../features';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';

const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const LOGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._@-]{2,63}$/;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export class LoginDto {
  @ApiProperty({ example: 'ramesh.patel' })
  @Transform(trimLower)
  @IsString()
  @MaxLength(64)
  loginId: string;

  @ApiProperty()
  @IsString()
  @MaxLength(PASSWORD_MAX)
  password: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @MaxLength(PASSWORD_MAX)
  currentPassword: string;

  @ApiProperty({ minLength: PASSWORD_MIN })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  newPassword: string;
}

export class SetPasswordDto {
  @ApiProperty({ minLength: PASSWORD_MIN })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password: string;
}

export class CreateAccountDto extends SetPasswordDto {
  @ApiProperty({ description: '3–64 characters: a-z, 0-9, dot, underscore, @ or dash', example: 'ramesh.patel' })
  @Transform(trimLower)
  @IsString()
  @Matches(LOGIN_ID_PATTERN, { message: 'loginId must be 3–64 characters: a-z, 0-9, dot, underscore, @ or dash' })
  loginId: string;

  @ApiProperty({ example: 'Ramesh Patel' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ description: 'Customer business; omit for a platform (super admin side) account' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ enum: ApiKeyRole, default: ApiKeyRole.OPERATOR, description: 'admin only without businessId' })
  @IsOptional()
  @IsEnum(ApiKeyRole)
  role?: ApiKeyRole;

  @ApiPropertyOptional({ enum: FEATURE_IDS, isArray: true, description: 'Business accounts: omit for every feature' })
  @IsOptional()
  @IsArray()
  @IsIn(FEATURE_IDS, { each: true })
  allowedFeatures?: string[];
}

export class UpdateAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ enum: ApiKeyRole })
  @IsOptional()
  @IsEnum(ApiKeyRole)
  role?: ApiKeyRole;

  @ApiPropertyOptional({ enum: FEATURE_IDS, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(FEATURE_IDS, { each: true })
  allowedFeatures?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  isActive?: boolean;
}
