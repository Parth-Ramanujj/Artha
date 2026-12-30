import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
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
import { DISCOVER_CHOICES, type DiscoverChoice } from '../sales-agent/discovery.service';

/** Spaces around a name are dropped before its length is checked, so a name of spaces is refused. */
const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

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

  /** Usage caps for every hire of this agent, e.g. {"dailyLeads":25}; checked by the service. */
  @IsOptional()
  @IsObject()
  limits?: Record<string, number>;
}

export class WorkforcePlanDto {
  @Trim()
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

  @ApiProperty({
    description: 'Agent id: whatsapp, social, sales, calling, crm, seller, google or team',
    example: 'sales',
  })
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
    description:
      'Your own limits for this hire, e.g. {"aiReplies":3000,"posts":60,"dailyLeads":25,"cycleLeads":500,"callMinutes":300}: when one is used up, AI replies tell the customer once and go to the team, "publish now" answers 403 and scheduled posts wait, lead searches stop and calls wait',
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

  /** This hire's own usage caps, e.g. {"callMinutes":500}; null clears them. Checked by the service. */
  @IsOptional()
  @IsObject()
  limits?: Record<string, number> | null;
}

export class CreateCustomerDto {
  @ApiProperty({ description: "Your customer's name", example: 'Shree Ganesh Traders' })
  @Trim()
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
  @Trim()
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

  /** Usage caps per agent id, e.g. {"sales":{"dailyLeads":50}}; null clears them. Checked by the service. */
  @IsOptional()
  @IsObject()
  agentLimits?: Record<string, Record<string, number>> | null;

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

export class HireLimitsDto {
  @ApiProperty({
    description: 'Your own limits for this hire; null or {} clears them',
    example: { dailyLeads: 25, callMinutes: 300 },
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  limits: Record<string, number> | null;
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

export class PartnerRenewDto extends RenewDto {
  @ApiPropertyOptional({
    description:
      'Your own unique id for this renewal. Sending the same id again returns the hire as it is (replayed: true) and charges nothing',
    example: 'order-1043',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[\w.:-]{1,100}$/)
  requestId?: string;
}

/** Saarthi on her own: the AI that answers the customer's WhatsApp chats. */
export class WhatsappAssistantDto {
  @ApiProperty() @ToStrictBoolean() @IsBoolean() enabled: boolean;

  @ApiPropertyOptional({ description: 'How the assistant talks and what it knows about the business' })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  instructions?: string;
}

/** One agent of the team switched on or off; the others keep working. */
export class AgentSwitchDto {
  @ApiProperty() @ToStrictBoolean() @IsBoolean() on: boolean;
}

/** Arjun's search right now; without a query, the autopilot's first query and place are used. */
export class SearchNowDto {
  @ApiPropertyOptional({ example: 'dentist' }) @IsOptional() @IsString() @MaxLength(100) query?: string;

  @ApiPropertyOptional({ example: 'Surat' }) @IsOptional() @IsString() @MaxLength(100) location?: string;

  @ApiPropertyOptional({ enum: DISCOVER_CHOICES, default: 'all', description: "'all' tries every source in turn" })
  @IsOptional()
  @IsIn(DISCOVER_CHOICES)
  source?: DiscoverChoice;

  @ApiPropertyOptional({ default: 10 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(100) radiusKm?: number;

  @ApiPropertyOptional({ description: 'Split the radius into cells and search each' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  grid?: boolean;

  @ApiPropertyOptional({ default: 5 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(50) cellKm?: number;

  @ApiPropertyOptional({ default: true, description: 'Also search other words for the same kind of business' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  expand?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Areas or pincodes to sweep; then the query needs no place' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  areas?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ['380015', '380054'],
    description: "Pincodes to search, each across its own area (exact match); they go before 'areas'",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @Matches(/^\d{3,10}$/, { each: true, message: 'Each pincode must be digits only, e.g. 380015' })
  pincodes?: string[];
}

export const CONNECT_SERVICES = ['google_business', 'youtube', 'instagram', 'linkedin'] as const;
export type ConnectService = (typeof CONNECT_SERVICES)[number];

/** Which account of the customer to connect: Google Business for Kirti, the others for Mira. */
export class ConnectServiceDto {
  @ApiProperty({ enum: CONNECT_SERVICES })
  @IsIn(CONNECT_SERVICES)
  service: ConnectService;
}

/** The customer's own mailbox for the sales agent's emails; the login is checked before it is saved. */
export class ConnectMailboxDto {
  @ApiProperty({ example: 'smtp.gmail.com' })
  @IsString()
  @Matches(/^[a-z0-9.-]{3,253}$/i, { message: 'host must be a server name like smtp.gmail.com' })
  host: string;

  @ApiPropertyOptional({ example: 587 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) username: string;

  @ApiProperty({ description: 'Stored in Artha only; never returned' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password: string;

  @ApiProperty({ example: 'agent@example.com' }) @IsEmail() @MaxLength(200) fromAddress: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) fromName?: string;
}

/** The partner's Brevo account sends the sales agent's emails (for hosts that block SMTP); replies go to replyTo. */
export class ConnectBrevoMailboxDto {
  @ApiProperty({ description: 'Brevo API key; stored in Artha only, never returned' })
  @IsString()
  @Matches(/^\S{20,200}$/, { message: 'apiKey must be the Brevo API key, with no spaces' })
  apiKey: string;

  @ApiProperty({ example: 'noreply@partner.com', description: 'A sender verified in that Brevo account' })
  @IsEmail()
  @MaxLength(200)
  fromAddress: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) fromName?: string;

  @ApiPropertyOptional({
    example: 'agent@example.com',
    description: "The customer's own address: leads' replies go here",
  })
  @IsOptional()
  @IsEmail()
  @MaxLength(200)
  replyTo?: string;
}

/** The customer's own number on the official WhatsApp Cloud API (Meta); Meta checks it before it is saved. */
export class ConnectCloudWhatsappDto {
  @ApiProperty({ description: 'Permanent access token (Meta system user); stored in Artha only, never returned' })
  @IsString()
  @Matches(/^\S{20,1000}$/, { message: 'accessToken must be the token Meta gave, with no spaces' })
  accessToken: string;

  @ApiProperty({ example: '123456789012345', description: 'Phone number ID from WhatsApp Manager' })
  @Matches(/^\d{5,30}$/, { message: 'phoneNumberId must be digits only' })
  phoneNumberId: string;

  @ApiPropertyOptional({ example: '987654321098765', description: 'WhatsApp Business Account ID' })
  @IsOptional()
  @Matches(/^\d{5,30}$/, { message: 'wabaId must be digits only' })
  wabaId?: string;
}

export class PipelineFollowUpDaysDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(30) hot?: number;
  @ApiPropertyOptional({ default: 3 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(60) warm?: number;
}

/** Lead autopilot settings; anything left out keeps its saved value. */
export class UpdatePipelineDto {
  @ApiPropertyOptional({ description: 'Switch the lead autopilot on or off (off by default)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ type: [String], example: ['dentist', 'gym'], description: 'Kinds of business to find' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  queries?: string[];

  @ApiPropertyOptional({ type: [String], example: ['Surat'], description: 'Places to search; one pair a day' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  locations?: string[];

  @ApiPropertyOptional({ default: 25 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(500) leadsPerDay?: number;

  @ApiPropertyOptional({ default: 24, description: 'Hours of WhatsApp silence before a call; 0 = never call' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(720)
  callAfterHours?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(500)
  maxCallsPerDay?: number;

  @ApiPropertyOptional({ default: 2, description: 'Quiet days on WhatsApp before email takes over; 0 = never' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(60)
  emailAfterDays?: number;

  @ApiPropertyOptional({ type: PipelineFollowUpDaysDto, description: 'Days between follow-ups by lead rating' })
  @IsOptional()
  @ValidateNested()
  @Type(() => PipelineFollowUpDaysDto)
  followUpDays?: PipelineFollowUpDaysDto;

  @ApiPropertyOptional({ default: 3 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(0) @Max(10) maxFollowUps?: number;
}
