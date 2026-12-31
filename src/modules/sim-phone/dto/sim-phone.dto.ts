import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ToStrictNumber } from '../../../common/utils/strict-boolean';
import { DASHBOARD_DAYS, type DashboardDays } from '../../ai-calling/call-dashboard';
import { AiCallOutcome } from '../../ai-calling/entities/ai-call.entity';
import { CALL_ACTIONS, type CallAction } from '../device-protocol';
import { SIM_CALL_OUTCOMES, type SimCallOutcome } from '../entities/sim-call.entity';

const SIM_CALL_REPLIES = ['positive', 'lead'] as const;
const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class CreatePairCodeDto {
  @ApiPropertyOptional({
    example: 'https://artha.example.com',
    description: 'The address the phone reaches this server at; with it the answer has a QR code for the app',
  })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true, require_tld: false })
  @MaxLength(200)
  server?: string;
}

export class PairPhoneDto {
  @ApiProperty({ example: 'ABCDE-FGHJK', description: 'The code the dashboard shows' })
  @IsString()
  @MaxLength(20)
  code: string;

  @ApiProperty({ example: 'Shop phone' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) model?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) androidVersion?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) appVersion?: string;
}

export class RenamePhoneDto {
  @ApiProperty() @Trim() @IsString() @IsNotEmpty() @MaxLength(60) name: string;
}

export class DialDto {
  @ApiProperty() @IsUUID() phoneId: string;
  @ApiProperty({ example: '98765 43210' }) @IsString() @MaxLength(30) number: string;
  @ApiPropertyOptional({ description: 'Which SIM of the phone; its own choice without it' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(3)
  simSlot?: number;
}

export class SendSimSmsDto extends DialDto {
  @ApiProperty({ example: 'Your order is ready' }) @Trim() @IsString() @IsNotEmpty() @MaxLength(500) body: string;
}

export class CallActionDto {
  @ApiProperty({ enum: CALL_ACTIONS }) @IsIn(CALL_ACTIONS) action: CallAction;
  @ApiPropertyOptional({ description: 'dtmf: the keys to press; route: earpiece, speaker, bluetooth or wired' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  value?: string;
}

export class ListSimMessagesDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() phoneId?: string;
  @ApiPropertyOptional({ description: 'Part of the number or the name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
  @ApiPropertyOptional() @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional() @IsOptional() @ToStrictNumber() @IsInt() @Min(0) offset?: number;
}

const InDays = () =>
  applyDecorators(
    ApiPropertyOptional({ enum: DASHBOARD_DAYS, description: 'Only today, or the last 7 or 30 days' }),
    IsOptional(),
    ToStrictNumber(),
    IsIn(DASHBOARD_DAYS),
  );

export class ListSimCallsDto extends ListSimMessagesDto {
  @ApiPropertyOptional({ enum: SIM_CALL_OUTCOMES }) @IsOptional() @IsIn(SIM_CALL_OUTCOMES) outcome?: SimCallOutcome;
  @ApiPropertyOptional({ enum: SIM_CALL_REPLIES, description: 'Only calls with a positive reply, or that gave a lead' })
  @IsOptional()
  @IsIn(SIM_CALL_REPLIES)
  only?: (typeof SIM_CALL_REPLIES)[number];
  @InDays() days?: DashboardDays;
}

export class SimReportDto {
  @InDays() days?: DashboardDays;
}

export class SaveReplyDto {
  @ApiProperty({ enum: AiCallOutcome }) @IsEnum(AiCallOutcome) reply: AiCallOutcome;
  @ApiPropertyOptional({ description: 'What was said, in your own words' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
