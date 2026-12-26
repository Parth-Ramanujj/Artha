import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { PAGE_IDS } from '../auth/features';

export class StartTrialDto {
  @ApiProperty({ description: 'Who the trial is for', example: 'Rahul Shah' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  name: string;

  @ApiPropertyOptional({ enum: [ApiKeyRole.OPERATOR, ApiKeyRole.VIEWER], default: ApiKeyRole.OPERATOR })
  @IsOptional()
  @IsIn([ApiKeyRole.OPERATOR, ApiKeyRole.VIEWER])
  role?: ApiKeyRole;

  @ApiProperty({ description: 'The only dashboard pages this person can open', enum: PAGE_IDS, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(PAGE_IDS, { each: true })
  pages: string[];

  @ApiProperty({ description: 'When the trial ends', example: '2027-01-31T18:00:00Z' })
  @IsDateString()
  expiresAt: string;
}
