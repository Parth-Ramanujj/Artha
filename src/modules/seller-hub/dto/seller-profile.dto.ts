import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ADDRESS_KINDS, BUSINESS_TYPES, type AddressKind, type BusinessType } from '../entities/seller-profile.entity';

/** Runs before the checks below. An emptied text becomes null, which clears the field. */
const Clean = (fix: (text: string) => string = text => text.trim()) =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? fix(value) || null : value));
const noSpaces = (text: string) => text.replace(/\s/g, '');
const code = (text: string) => noSpaces(text).toUpperCase();

export class SellerAddressDto {
  @ApiProperty({ enum: ADDRESS_KINDS })
  @IsIn(ADDRESS_KINDS)
  kind: AddressKind;

  @ApiProperty({ minLength: 1, maxLength: 200 })
  @Clean()
  @IsString()
  @MaxLength(200)
  line1: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  line2?: string | null;

  @ApiProperty({ minLength: 1, maxLength: 80 })
  @Clean()
  @IsString()
  @MaxLength(80)
  city: string;

  @ApiProperty({ minLength: 1, maxLength: 60 })
  @Clean()
  @IsString()
  @MaxLength(60)
  state: string;

  @ApiProperty({ pattern: '^[1-9]\\d{5}$' })
  @Clean()
  @Matches(/^[1-9]\d{5}$/)
  pincode: string;
}

/** Left out keeps the saved value; null or an empty text clears it. */
export class SaveSellerProfileDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 150 })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  legalName?: string | null;

  @ApiPropertyOptional({ enum: BUSINESS_TYPES, nullable: true })
  @Clean()
  @IsOptional()
  @IsIn(BUSINESS_TYPES)
  businessType?: BusinessType | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 15 })
  @Clean(code)
  @IsOptional()
  @IsString()
  @MaxLength(15)
  gstin?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 30, description: 'For a seller without a GSTIN' })
  @Clean(code)
  @IsOptional()
  @IsString()
  @MaxLength(30)
  enrolmentId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 10 })
  @Clean(code)
  @IsOptional()
  @IsString()
  @MaxLength(10)
  pan?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100 })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  brandName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  trademarkNo?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 150 })
  @Clean()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  bankHolder?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    pattern: '^\\d{4}$',
    description: 'Last 4 digits only; never send the full account number',
  })
  @Clean()
  @IsOptional()
  @Matches(/^\d{4}$/)
  bankLast4?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 11 })
  @Clean(code)
  @IsOptional()
  @IsString()
  @MaxLength(11)
  bankIfsc?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 })
  @Clean()
  @IsOptional()
  @IsEmail()
  @MaxLength(200)
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: '^\\+?\\d{10,15}$' })
  @Clean(noSpaces)
  @IsOptional()
  @Matches(/^\+?\d{10,15}$/)
  phone?: string | null;

  @ApiPropertyOptional({ type: [SellerAddressDto], nullable: true, maxItems: 20, description: 'Replaces the list' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SellerAddressDto)
  addresses?: SellerAddressDto[] | null;
}
