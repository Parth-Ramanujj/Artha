import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { ToStrictBoolean } from '../../../common/utils/strict-boolean';
import { IntegrationType } from '../entities/integration.entity';

const trimIfString = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateIntegrationDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(Object.values(IntegrationType))
  @MaxLength(30)
  type: string;

  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateIntegrationDto {
  @IsOptional()
  @Transform(trimIfString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  enabled?: boolean;
}

/** Body of POST /integrations/:id/test-email. */
export class TestEmailDto {
  @IsString()
  @MaxLength(320)
  to: string;
}

/** Body of POST /google/:id/lookup. */
export class SheetLookupDto {
  @IsString()
  @MaxLength(200)
  spreadsheetId: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  sheetName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyColumn?: string;

  @IsString()
  @MaxLength(500)
  value: string;
}

/** Body of POST /google/:id/test. */
export class GoogleTestDto {
  @IsOptional()
  @IsString()
  @MaxLength(20)
  service?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  spreadsheetId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  range?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  text?: string;
}
