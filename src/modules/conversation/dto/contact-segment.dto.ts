import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { OptionalNotNull } from '../../../common/utils/optional-not-null';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';

/** The ids go into one query, and a database takes only so many values there (SQLite 32,766; Postgres 65,535). */
const MAX_STATIC_CONTACTS = 10_000;

/** Who a dynamic segment holds. Anything else is refused: an unknown filter would silently match every contact. */
export class SegmentFiltersDto {
  /** Contacts with any of these tags. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @Matches(/\S/, { each: true, message: 'tags must not be blank' })
  tags?: string[];

  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  hasEmail?: boolean;

  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  hasPhone?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/\S/, { message: 'nameContains must not be blank' })
  nameContains?: string;
}

export class CreateContactSegmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SegmentFiltersDto)
  filters?: SegmentFiltersDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_STATIC_CONTACTS)
  @IsString({ each: true })
  staticContactIds?: string[];

  @OptionalNotNull()
  @IsEnum(['dynamic', 'static'] as const)
  type?: 'dynamic' | 'static';
}

export class UpdateContactSegmentDto {
  @OptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SegmentFiltersDto)
  filters?: SegmentFiltersDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_STATIC_CONTACTS)
  @IsString({ each: true })
  staticContactIds?: string[];
}
