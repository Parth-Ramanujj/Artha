import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class ConnectShopifyDto {
  @ApiProperty({ example: 'my-shop.myshopify.com' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  shopDomain: string;

  @ApiProperty({ description: 'Client ID of the Dev Dashboard app installed on the store' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  clientId: string;

  @ApiPropertyOptional({ description: 'Client secret (also verifies webhooks). Leave empty to keep the saved one.' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  clientSecret?: string;

  @ApiPropertyOptional({ description: 'Only for older admin-created custom apps: their Admin API access token' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  accessToken?: string;

  @ApiPropertyOptional({ description: 'When true, removes any previously saved legacy Admin API access token' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  clearAccessToken?: boolean;
}

export class ShopifyRecoveryDto {
  @ApiPropertyOptional()
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @ApiPropertyOptional({ enum: [15, 30, 60, 120, 240, 720, 1440] })
  @IsInt()
  @IsIn([15, 30, 60, 120, 240, 720, 1440])
  @IsOptional()
  delayMinutes?: number;

  @ApiPropertyOptional({ example: 'COMEBACK10', description: 'A discount code you created in Shopify' })
  @IsString()
  @MaxLength(60)
  @IsOptional()
  discountCode?: string;

  @ApiPropertyOptional({ description: 'Placeholders: {{first_name}} {{checkout_url}} {{total}} {{discount_code}}' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  messageTemplate?: string;

  @ApiPropertyOptional({ description: 'WhatsApp number (session id) that sends the reminders' })
  @IsString()
  @MaxLength(100)
  @IsOptional()
  sessionId?: string;

  @ApiPropertyOptional({ example: '91', description: 'Added to phone numbers saved without a country code' })
  @Matches(/^\d{1,4}$/)
  @IsOptional()
  defaultCountryCode?: string;

  @ApiPropertyOptional({
    example: 24,
    description: 'Minimum hours between cart reminders to the same phone (0 = unlimited)',
  })
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(168)
  @IsOptional()
  recoveryCooldownHours?: number;

  @ApiPropertyOptional({ default: true, description: 'Hold reminders during quiet hours until they end' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  quietHoursEnabled?: boolean;

  @ApiPropertyOptional({ example: '21:00', description: 'Quiet hours start (HH:mm, 24h)' })
  @IsString()
  @Matches(/^([01]?\d|2[0-3]):[0-5]\d$/)
  @IsOptional()
  quietStart?: string;

  @ApiPropertyOptional({ example: '09:00', description: 'Quiet hours end (HH:mm, 24h)' })
  @IsString()
  @Matches(/^([01]?\d|2[0-3]):[0-5]\d$/)
  @IsOptional()
  quietEnd?: string;

  @ApiPropertyOptional({ example: 'Asia/Kolkata', description: 'IANA timezone for quiet hours' })
  @IsString()
  @MaxLength(64)
  @IsOptional()
  timezone?: string;

  @ApiPropertyOptional({ description: 'Approved Meta template used when sending via an official Cloud API number' })
  @ValidateIf((_o: ShopifyRecoveryDto, v: unknown) => v !== null && v !== undefined)
  @IsObject()
  @IsOptional()
  metaTemplate?: Record<string, unknown> | null;
}

export class ShopifyTestDto {
  @ApiProperty({ example: '919876543210' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  phone: string;
}
