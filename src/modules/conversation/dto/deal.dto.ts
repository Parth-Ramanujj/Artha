import {
  ArrayMaxSize,
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsEnum,
  IsArray,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DealStage, DealPriority } from '../entities/deal.entity';
import { OptionalNotNull } from '../../../common/utils/optional-not-null';
import { ToStrictNumber } from '../../../common/utils/strict-boolean';

export class CreateDealDto {
  @ApiProperty({ description: 'Title or opportunity name' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @ApiPropertyOptional({ description: 'Linked CRM contact ID (fills name/phone when omitted)' })
  @IsString()
  @IsOptional()
  contactId?: string;

  @ApiPropertyOptional({ description: 'Linked conversation ID' })
  @IsString()
  @IsOptional()
  conversationId?: string;

  @ApiPropertyOptional({ description: 'Contact person name' })
  @IsString()
  @MaxLength(255)
  @IsOptional()
  contactName?: string;

  @ApiPropertyOptional({ description: 'WhatsApp contact phone' })
  @IsString()
  @MaxLength(50)
  @IsOptional()
  contactPhone?: string;

  @ApiPropertyOptional({ description: 'Estimated deal value in INR' })
  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @IsOptional()
  amount?: number;

  @ApiPropertyOptional({ enum: DealStage, default: DealStage.LEAD })
  @IsEnum(DealStage)
  @IsOptional()
  stage?: DealStage;

  @ApiPropertyOptional({ enum: DealPriority, default: DealPriority.MEDIUM })
  @IsEnum(DealPriority)
  @OptionalNotNull()
  priority?: DealPriority;

  @ApiPropertyOptional({ description: 'Assigned agent name or ID' })
  @IsString()
  @MaxLength(100)
  @IsOptional()
  assignedTo?: string;

  @ApiPropertyOptional({ description: 'Internal deal notes' })
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiPropertyOptional({ type: [String], description: 'Tags associated with the deal' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @IsOptional()
  tags?: string[];
}

export class UpdateDealDto {
  @ApiPropertyOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @OptionalNotNull()
  title?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  contactId?: string | null;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  conversationId?: string | null;

  @ApiPropertyOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @OptionalNotNull()
  contactName?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @OptionalNotNull()
  contactPhone?: string;

  @ApiPropertyOptional()
  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @OptionalNotNull()
  amount?: number;

  @ApiPropertyOptional({ enum: DealStage })
  @IsEnum(DealStage)
  @OptionalNotNull()
  stage?: DealStage;

  @ApiPropertyOptional({ enum: DealPriority })
  @IsEnum(DealPriority)
  @OptionalNotNull()
  priority?: DealPriority;

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(100)
  @OptionalNotNull()
  assignedTo?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @IsOptional()
  tags?: string[];
}
