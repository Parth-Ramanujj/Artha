import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { DOCUMENT_TYPES, type DocumentType } from '../seller-platforms';
import { DAY } from './seller-hub.dto';

/** In a change, what is left out keeps the saved value; null clears it. */
export class SaveSellerDocumentDto {
  @ApiProperty({ enum: DOCUMENT_TYPES })
  @IsIn(DOCUMENT_TYPES)
  type: DocumentType;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 60, description: 'Never an Aadhaar number' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  number?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'YYYY-MM-DD; null clears it' })
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  expiresOn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}
