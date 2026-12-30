import { ApiProperty, ApiPropertyOptional, IntersectionType } from '@nestjs/swagger';
import { plainToInstance, Transform, Type, type ClassConstructor } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import { DAY } from '../dto/seller-hub.dto';
import { ORDER_STATUSES, RETURN_REASONS, type OrderStatus, type ReturnReason } from '../entities/seller-order.entity';
import { DOCUMENT_KINDS, type DocumentKind } from './order-documents';
import type { OrderField, SettlementField } from './order-file';
import { SLA_STATES, STEPS, type Sla, type Step } from './order-rules';

const MAX_PAGE = 100_000;

export class OrderPeriodDto {
  @ApiPropertyOptional({ maxLength: 40, description: "A marketplace, or `direct` for the seller's own sales" })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  platformId?: string;

  @ApiPropertyOptional({ description: 'Ordered from this day (YYYY-MM-DD, India)' })
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ description: 'Ordered up to and with this day' })
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ maxLength: 80, description: 'A part of an order number, AWB, invoice number or SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}

class PageDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ListOrdersDto extends IntersectionType(OrderPeriodDto, PageDto) {
  @ApiPropertyOptional({ enum: ORDER_STATUSES })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  status?: OrderStatus;

  @ApiPropertyOptional({ enum: SLA_STATES, description: 'Only open orders have one' })
  @IsOptional()
  @IsIn(SLA_STATES)
  sla?: Sla;
}

export const SETTLEMENT_FILTERS = ['matched', 'short', 'over', 'unpaid'] as const;

export class ListSettlementsDto extends IntersectionType(OrderPeriodDto, PageDto) {
  @ApiPropertyOptional({ enum: SETTLEMENT_FILTERS })
  @IsOptional()
  @IsIn(SETTLEMENT_FILTERS)
  state?: (typeof SETTLEMENT_FILTERS)[number];
}

export class ReturnsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, default: 30 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

/** Left out keeps the saved value; null or an empty text clears it. */
export class SaveBuyerDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  buyerName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 60, description: 'An Indian state' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  buyerState?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: '^[1-9]\\d{5}$' })
  @IsOptional()
  @Matches(/^([1-9]\d{5})?$/, { message: 'A PIN code has 6 digits' })
  buyerPincode?: string | null;
}

export class SaleItemDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  sku: string;

  @ApiProperty({ minimum: 1, maximum: 100_000 })
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(100_000)
  qty: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'For one piece, GST included, in paise; left out: the price in the catalog',
  })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  pricePaise?: number | null;
}

export class SaleDto extends SaveBuyerDto {
  @ApiPropertyOptional({
    minLength: 16,
    maxLength: 36,
    description:
      'A random text for each new sale. The same one again returns the first sale instead of saving a second',
  })
  @IsOptional()
  @IsString()
  @MinLength(16)
  @MaxLength(36)
  requestId?: string;

  @ApiPropertyOptional({ maxLength: 80, description: "The seller's own number; left out: the next D-000001" })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  orderId?: string;

  @ApiPropertyOptional({ description: 'ISO time; left out: now' })
  @IsOptional()
  @IsISO8601({ strict: true })
  orderedAt?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  awb?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  courier?: string;

  @ApiProperty({ type: [SaleItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items: SaleItemDto[];
}

export class SetStatusDto {
  @ApiProperty({ type: [String], maxItems: 500 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  ids: string[];

  @ApiProperty({ enum: STEPS })
  @IsIn(STEPS)
  status: Step;

  @ApiPropertyOptional({ maxLength: 60, description: 'Only for one order' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  awb?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  courier?: string;
}

export class ReturnDto {
  @ApiProperty({ enum: ['return', 'rto'] })
  @IsIn(['return', 'rto'])
  kind: 'return' | 'rto';

  @ApiProperty({ enum: RETURN_REASONS })
  @IsIn(RETURN_REASONS)
  reason: ReturnReason;

  @ApiProperty({ enum: ['good', 'damaged'], description: 'Good pieces go back to the stock' })
  @IsIn(['good', 'damaged'])
  condition: 'good' | 'damaged';

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

export class DocumentsDto {
  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  ids: string[];

  @ApiProperty({ enum: DOCUMENT_KINDS })
  @IsIn(DOCUMENT_KINDS)
  kind: DocumentKind;
}

/** The position of a column in the file, from 0. */
const Position = (required = false): PropertyDecorator => {
  const decorators = [ToStrictNumber(), IsInt(), Min(0), Max(499), ...(required ? [] : [IsOptional()])];
  const describe = required ? ApiProperty : ApiPropertyOptional;
  return (target, key) =>
    [...decorators, describe({ type: Number, nullable: !required, minimum: 0, maximum: 499 })].forEach(d =>
      d(target, key),
    );
};

export class OrderColumnsDto implements Partial<Record<OrderField, number | null>> {
  @Position(true) orderId: number;
  @Position(true) sku: number;
  @Position() name?: number;
  @Position() qty?: number;
  /** For one piece. */
  @Position() price?: number;
  /** For all pieces of the row; used when `price` is empty. */
  @Position() lineTotal?: number;
  @Position() status?: number;
  @Position() orderedAt?: number;
  @Position() dispatchBy?: number;
  @Position() buyerName?: number;
  @Position() buyerState?: number;
  @Position() buyerPincode?: number;
  @Position() awb?: number;
  @Position() courier?: number;
}

export class SettlementColumnsDto implements Partial<Record<SettlementField, number | null>> {
  @Position(true) orderId: number;
  @Position(true) amount: number;
  @Position() ref?: number;
  @Position() on?: number;
  @Position() type?: number;
}

/** A form with a file has only text fields, so the columns come as JSON. */
const Json = (type: () => ClassConstructor<object>) =>
  Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    try {
      const value = JSON.parse(String(obj[key])) as object;
      return Array.isArray(value) ? null : plainToInstance(type(), value);
    } catch {
      return null; // refused by ValidateNested
    }
  });

export class ImportOrdersDto {
  @ApiProperty({ maxLength: 40, description: 'The marketplace the file is from, or `direct`' })
  @IsString()
  @MaxLength(40)
  platformId: string;

  @ApiProperty({ type: String, description: 'JSON: field → position of its column, like {"orderId":0,"sku":3}' })
  @Json(() => OrderColumnsDto)
  @ValidateNested()
  columns: OrderColumnsDto;

  @ApiPropertyOptional({
    default: true,
    description: 'false for old orders whose pieces are already out of the stock counted here',
  })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  takeStock?: boolean;
}

export class ImportSettlementsDto {
  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  platformId: string;

  @ApiProperty({ type: String, description: 'JSON: field → position of its column, like {"orderId":0,"amount":5}' })
  @Json(() => SettlementColumnsDto)
  @ValidateNested()
  columns: SettlementColumnsDto;
}
