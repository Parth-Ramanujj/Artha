import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBase64,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import { LIST_STATUSES, type ListStatus } from '../entities/call-list-contact.entity';
import { INCOMING_HOURS, INCOMING_MODES, type IncomingHours, type IncomingMode } from '../entities/voice-agent.entity';

export class VoiceAgentDto {
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(60) personaName?: string;
  @IsOptional() @IsString() @MaxLength(120) companyName?: string;
  @IsOptional() @IsString() @MaxLength(1000) greeting?: string;
  @IsOptional() @IsString() @MaxLength(8000) script?: string;
  @IsOptional() @IsString() @MaxLength(2000) verifiedLeadCriteria?: string;
  @IsOptional() @IsIn(['gu-IN', 'hi-IN']) defaultLanguage?: string;
  @IsOptional() @IsString() @MaxLength(60) @Matches(/^[a-z0-9_]+$/) gujaratiVoice?: string;
  @IsOptional() @IsString() @MaxLength(60) @Matches(/^[a-z0-9_]+$/) hindiVoice?: string;
  @IsOptional() @ToStrictNumber() @IsNumber() pace?: number;
  @IsOptional() @IsString() @MaxLength(80) model?: string;
  @IsOptional() @ToStrictNumber() @IsInt() maxCallSeconds?: number;
  @IsOptional() @ToStrictNumber() @IsInt() concurrency?: number;
  @IsOptional() @ToStrictNumber() @IsInt() maxAttempts?: number;
  @IsOptional() @ToStrictNumber() @IsInt() retryAfterMinutes?: number;
  @IsOptional() @IsString() callingStart?: string;
  @IsOptional() @IsString() callingEnd?: string;
  @IsOptional() @IsString() @MaxLength(50) callingTimezone?: string;
  @IsOptional() @ToStrictBoolean() @IsBoolean() whatsappFollowup?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) whatsappMessage?: string | null;
  @IsOptional() @IsString() @MaxLength(36) whatsappSessionId?: string | null;
  /** Makes the calls from the SIM of this paired phone. */
  @IsOptional() @IsUUID() simPhoneId?: string | null;
  @IsOptional() @ToStrictNumber() @IsInt() @Min(0) @Max(3) simSlot?: number | null;
  /** Answering calls that ring on that phone. */
  @IsOptional() @IsIn(INCOMING_MODES) incomingMode?: IncomingMode;
  @IsOptional() @ToStrictNumber() @IsInt() @Min(5) @Max(60) incomingAfterSeconds?: number;
  @IsOptional() @IsIn(INCOMING_HOURS) incomingHours?: IncomingHours;
  @IsOptional() @IsString() @MaxLength(1000) incomingGreeting?: string | null;
}

/** 8 kHz mu-law, which the dashboard makes of any sound file or microphone. Three minutes are 1.92 million letters. */
export class RecordingDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsBase64() @MaxLength(1_950_000) audio: string;
}

export class QueueCallDto {
  @ApiProperty({ example: '+919876543210' })
  @IsString()
  @MaxLength(30)
  phone: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() agentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() leadId?: string;
}

export class DeleteNumberDto {
  @ApiProperty({ example: '+919876543210' })
  @IsString()
  @MaxLength(30)
  phone: string;
}

export class BatchContactDto {
  @IsString() @MaxLength(30) phone: string;
  @IsOptional() @IsString() @MaxLength(120) name?: string | null;
}

export class CreateBatchDto {
  @ApiProperty() @IsString() @MaxLength(150) name: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() agentId?: string;
  @ApiPropertyOptional() @IsOptional() @ToStrictBoolean() @IsBoolean() sendWhatsapp?: boolean;
  @ApiProperty({
    enum: [true],
    description: 'Confirms that these people agreed to be called and are not on the national DND list',
  })
  @ToStrictBoolean()
  @Equals(true, { message: 'Confirm that these people agreed to be called and are not on the national DND list' })
  consentConfirmed: boolean;

  @ApiPropertyOptional({ enum: ['upload', 'leads'] }) @IsOptional() @IsIn(['upload', 'leads']) source?: string;

  @ApiProperty({ type: [BatchContactDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10_000)
  @ValidateNested({ each: true })
  @Type(() => BatchContactDto)
  contacts: BatchContactDto[];
}

export class BatchActionDto {
  @ApiProperty({
    enum: ['pause', 'resume', 'cancel', 'stop'],
    description: "'cancel' lets calls in progress finish; 'stop' ends them too",
  })
  @IsIn(['pause', 'resume', 'cancel', 'stop'])
  action: 'pause' | 'resume' | 'cancel' | 'stop';
}

export class PublicUrlDto {
  @ApiProperty({ example: 'https://abc.trycloudflare.com' })
  @IsString()
  @MaxLength(300)
  url: string;
}

export class TestCallDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() agentId?: string;
}

/** Body of PUT /ai-calling/providers/secrets/:name; null (or empty) removes the saved key. */
export class SaveProviderSecretDto {
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  value?: string | null;
}

// ── call lists (plan 029) ──

export class UploadCallListDto {
  @ApiPropertyOptional({ description: 'Name of the list; the file name when empty' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;
}

export class ListPageDto {
  @ApiPropertyOptional() @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(1000) page?: number;
  @ApiPropertyOptional() @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(100) limit?: number;
}

export class ListContactsQueryDto extends ListPageDto {
  @ApiPropertyOptional({ enum: LIST_STATUSES }) @IsOptional() @IsIn(LIST_STATUSES) status?: ListStatus;
  @ApiPropertyOptional({ description: 'Part of a name, business or number' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  q?: string;
}

export class UpdateListContactDto {
  @ApiPropertyOptional({ enum: LIST_STATUSES }) @IsOptional() @IsIn(LIST_STATUSES) status?: ListStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

export class CallListDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() agentId?: string;
  @ApiPropertyOptional({ enum: ['new', 'not_done'], description: "'not_done': new, not answered and call back" })
  @IsOptional()
  @IsIn(['new', 'not_done'])
  only?: 'new' | 'not_done';
  @ApiProperty({
    enum: [true],
    description: 'Confirms that these people agreed to be called and are not on the national DND list',
  })
  @ToStrictBoolean()
  @Equals(true, { message: 'Confirm that these people agreed to be called and are not on the national DND list' })
  consentConfirmed: boolean;
}

// ── "Write with AI" (plan 031) ──

export class DraftScriptDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(120) companyName: string;
  @ApiProperty({ description: 'What the business sells, in a few words' })
  @IsString()
  @Length(10, 1000)
  sells: string;
  @ApiPropertyOptional({ description: 'Who the agent calls' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  audience?: string;
  @ApiPropertyOptional({ description: 'Goal of the call' }) @IsOptional() @IsString() @MaxLength(300) goal?: string;
  @ApiProperty({ enum: ['gu-IN', 'hi-IN'] }) @IsIn(['gu-IN', 'hi-IN']) language: 'gu-IN' | 'hi-IN';
  @ApiPropertyOptional({ description: 'Agent whose AI model writes it; the default agent otherwise' })
  @IsOptional()
  @IsUUID()
  agentId?: string;
}
