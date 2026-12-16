import { IsIn, IsString, IsOptional, IsArray, IsInt, Min, ValidateNested, IsNumber, IsObject } from 'class-validator';
import { Type } from 'class-transformer';
import { AbTestStatus } from '../entities/ab-test.entity';
import { ToStrictNumber } from '../../../common/utils/strict-boolean';

class VariantDto {
  @IsString()
  id: string;

  @IsString()
  name: string;

  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  weight: number;

  @IsObject()
  content: Record<string, unknown>;
}

export class CreateAbTestDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants: VariantDto[];

  @IsOptional()
  @IsInt()
  @Min(10)
  sampleSize?: number;
}

export class UpdateAbTestDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants?: VariantDto[];

  @IsOptional()
  @IsInt()
  @Min(10)
  sampleSize?: number;

  @IsOptional()
  @IsIn([AbTestStatus.DRAFT, AbTestStatus.PAUSED]) // start and complete have their own routes
  status?: AbTestStatus;
}
