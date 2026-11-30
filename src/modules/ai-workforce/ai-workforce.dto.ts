import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class WorkforceAgentPriceDto {
  @IsString()
  @Matches(/^[a-z0-9-]{1,20}$/)
  id: string;

  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  monthlyPrice: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  includes?: string;
}

export class WorkforcePlanDto {
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  label: string;

  @IsInt()
  @Min(1)
  @Max(3650)
  days: number;

  @IsNumber()
  @Min(0)
  @Max(90)
  discountPct: number;
}

/** The editable price list. Costs stay out of it: GET is public so the brochure can show prices. */
export class WorkforceCatalogDto {
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  setupFee: number;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => WorkforceAgentPriceDto)
  agents: WorkforceAgentPriceDto[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => WorkforcePlanDto)
  plans: WorkforcePlanDto[];
}
