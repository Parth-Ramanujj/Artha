import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsObject,
  IsUUID,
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
import { ToStrictBoolean, ToStrictNumber } from '../../common/utils/strict-boolean';

export class WorkforceAgentPriceDto {
  @IsString()
  @Matches(/^[a-z0-9-]{1,20}$/)
  id: string;

  @ToStrictNumber()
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

  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(3650)
  days: number;

  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @Max(90)
  discountPct: number;
}

/** The editable price list. Costs stay out of it: GET is public so the brochure can show prices. */
export class WorkforceCatalogDto {
  @ToStrictNumber()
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

const AGENT_ID = /^[a-z0-9-]{1,20}$/;

export class HireDto {
  @ApiProperty({ description: 'Customer business id (from POST /ai-workforce/partner/customers)' })
  @IsUUID()
  customerId: string;

  @ApiProperty({ description: 'Agent id: whatsapp, social, sales, calling, crm, google or team', example: 'sales' })
  @Matches(AGENT_ID)
  agentId: string;

  @ApiProperty({ description: 'Length of the plan in days (30 = monthly)', example: 30 })
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(3650)
  days: number;

  @ApiPropertyOptional({
    description:
      'Your own unique id for this hire request. Sending the same id again returns the first hire (apiKey null) and charges nothing',
    example: 'order-1042',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[\w.:-]{1,100}$/)
  requestId?: string;

  @ApiPropertyOptional({ description: 'How you sold it', enum: ['purchase', 'growth_plan', 'admin'] })
  @IsOptional()
  @IsIn(['purchase', 'growth_plan', 'admin'])
  source?: 'purchase' | 'growth_plan' | 'admin';

  @ApiPropertyOptional({
    description: 'Plan allowances shown next to usage (not enforced), e.g. {"dailyLeads":25,"callMinutes":300}',
  })
  @IsOptional()
  @IsObject()
  limits?: Record<string, number>;
}

/** The super admin also records what the customer pays; partners set their own prices outside. */
export class AdminHireDto extends HireDto {
  @IsOptional()
  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  price?: number;

  @IsOptional()
  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  setupFee?: number;
}

export class EditHireDto {
  @IsOptional()
  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  price?: number;

  @IsOptional()
  @IsDateString()
  endsAt?: string;
}

export class CreateCustomerDto {
  @ApiProperty({ description: "Your customer's name", example: 'Shree Ganesh Traders' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ description: 'Your own id for this customer, so you can find it again' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  externalId?: string;
}

export class UpdatePartnerDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  contact?: string | null;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(100_000)
  maxCustomers?: number;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(95)
  discountPct?: number;

  /** Fixed monthly wholesale price per agent id; null clears them all. */
  @IsOptional()
  @IsObject()
  agentPrices?: Record<string, number> | null;

  /** Agent ids the partner may sell; null = all. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(AGENT_ID, { each: true })
  allowedAgents?: string[] | null;

  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  isActive?: boolean;
}

export class CreatePartnerDto extends UpdatePartnerDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string = '';
}

export class BillingDto {
  @ApiProperty({ description: 'true = partners pay wholesale from their wallet; false = test mode, hires are free' })
  @ToStrictBoolean()
  @IsBoolean()
  enabled: boolean;
}

export class PageQueryDto {
  @ApiPropertyOptional({ description: 'Rows per page, 1-200', example: 50 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({ description: 'From this time (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Up to this time (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class HireQueryDto {
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({ enum: ['active', 'expired', 'stopped'] })
  @IsOptional()
  @IsIn(['active', 'expired', 'stopped'])
  status?: 'active' | 'expired' | 'stopped';

  @IsOptional()
  @Matches(AGENT_ID)
  agentId?: string;

  @ApiPropertyOptional({ description: 'Customer business id' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Customer name contains' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'Only hires changed at or after this time (ISO 8601), for syncing' })
  @IsOptional()
  @IsDateString()
  updatedSince?: string;
}

/** Admin only: also filter by partner ("direct" = the super admin's own hires). */
export class AdminHireQueryDto extends HireQueryDto {
  @IsOptional()
  @Matches(/^([0-9a-f-]{36}|direct)$/)
  partnerId?: string;
}

export class ActivityQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(['info', 'warn', 'error'])
  severity?: 'info' | 'warn' | 'error';

  @ApiPropertyOptional({ description: 'Request path contains' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class CustomerQueryDto {
  @ApiPropertyOptional({ description: 'Your own customer id (exact match)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  externalId?: string;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  offset?: number;
}

export class OverviewQueryDto {
  @IsOptional()
  @IsIn(['7d', '30d', '90d'])
  period?: '7d' | '30d' | '90d';
}

export class RenewDto {
  @ApiPropertyOptional({ description: "Days to extend by; default = the hire's own length", example: 365 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(3650)
  days?: number;
}
