import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { ToStrictNumber } from '../../../common/utils/strict-boolean';

export class ListChatArchivesDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ArchiveMessagesDto {
  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  beforeSeq?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 500 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class UpdateChatArchiveDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 100 })
  @IsOptional()
  @ValidateIf((v: UpdateChatArchiveDto) => v.myName !== null)
  @IsString()
  @MaxLength(100)
  myName?: string | null;

  @ApiPropertyOptional({ nullable: true, pattern: '^\\d{8,15}$' })
  @IsOptional()
  @ValidateIf((v: UpdateChatArchiveDto) => v.phone !== null)
  @IsString()
  @Matches(/^\d{8,15}$/)
  phone?: string | null;
}
