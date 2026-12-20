import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';
import { IntegrationType } from '../entities/integration.entity';

const trimIfString = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateIntegrationDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(Object.values(IntegrationType))
  @MaxLength(30)
  type: string;

  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateIntegrationDto {
  @IsOptional()
  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  enabled?: boolean;
}
