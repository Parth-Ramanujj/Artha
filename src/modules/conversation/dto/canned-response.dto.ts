import { PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsNotEmpty, IsOptional, Matches, MaxLength } from 'class-validator';

const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class CreateCannedResponseDto {
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  @Trim()
  @IsString()
  @Matches(/[^/\s]/, { message: 'shortcut should not be empty' })
  @MaxLength(50)
  shortcut: string;

  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  content: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  category?: string;
}

export class UpdateCannedResponseDto extends PartialType(CreateCannedResponseDto) {}
