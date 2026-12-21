import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { LOOKUP_SCOPES } from '../username-lookup.service';
import type { LookupScope } from '../username-lookup.service';

export class UsernameLookupDto {
  @ApiProperty({ description: 'Username to look up', example: 'blue', maxLength: 64 })
  @IsString()
  // Letters, digits, "_", "." and "-", not starting with "-": it is passed to the checker as a CLI argument.
  @Matches(/^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,63}$/, {
    message: 'username may contain only letters, digits, "_", "." and "-" (max 64, not starting with "-")',
  })
  username: string;

  @ApiPropertyOptional({
    description: 'priority = Tier 1 only (default), all = Tier 1 then Tier 2, secondary = Tier 2 only',
    enum: LOOKUP_SCOPES,
    default: 'priority',
  })
  @IsOptional()
  @IsIn(LOOKUP_SCOPES)
  scope?: LookupScope;
}
