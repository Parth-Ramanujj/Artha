import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RefreshAccessTokenDto {
  @ApiProperty({ description: 'New Cloud API access token' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  accessToken: string;
}
