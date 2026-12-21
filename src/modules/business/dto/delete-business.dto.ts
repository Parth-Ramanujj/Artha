import { IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class DeleteBusinessDto {
  @ApiProperty({ description: "The business's exact name, typed by the person deleting it", example: 'Acme Store' })
  @IsString()
  @MaxLength(100)
  confirmName: string;
}
