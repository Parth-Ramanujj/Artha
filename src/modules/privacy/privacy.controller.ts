import { BadRequestException, Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { CurrentApiKey, OwnBusinessAdmin, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { PersonErasureService } from './person-erasure.service';

export class ErasePersonDto {
  @ApiPropertyOptional({ description: 'A contact of the person; send this or leadId' })
  @IsOptional()
  @IsUUID()
  contactId?: string;

  @ApiPropertyOptional({ description: 'A lead of the person; send this or contactId' })
  @IsOptional()
  @IsUUID()
  leadId?: string;
}

@ApiTags('privacy')
@Controller('privacy')
@RequireActiveBusiness()
export class PrivacyController {
  constructor(private readonly erasure: PersonErasureService) {}

  @Post('erase-person')
  @RequireUnscopedKey()
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Erase everything this business stores about one person; answers how much of each kind was erased',
    description:
      'Deals keep their amount, stage and dates without the person. Invoices and an opt-out ("stop") are kept.',
  })
  async erasePerson(@CurrentApiKey() apiKey: ApiKey, @Body() dto: ErasePersonDto) {
    if (!dto.contactId === !dto.leadId) throw new BadRequestException('Send either contactId or leadId');
    return this.erasure.erase(apiKey?.businessId ?? null, dto);
  }
}
